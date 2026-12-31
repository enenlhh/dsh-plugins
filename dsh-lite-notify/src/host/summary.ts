/**
 * The host-side AI summary engine (notification body mode `llm-summary`).
 *
 * On `turn/end` the engine reads the session's last assistant message and asks
 * the configured model for a one-line condensation. The client fetches the
 * result over the `notifierState` remote before notifying.
 *
 * Freshness contract (this is what makes the body describe the turn that just
 * finished rather than the previous one): every stored summary bumps a
 * per-session `generation`. The client first peeks the current generation,
 * then requests `generation >= peeked + 1`; the engine long-polls up to
 * `maxWaitMs` (capped at {@link MAX_WAIT_CAP_MS}) and returns the newest entry
 * with its generation either way, so the client can tell "fresh" from "stale"
 * and fall back to the reply preview when nothing fresh arrived.
 *
 * Everything degrades silently: without the `llm` service, without a
 * configured model, or on any stream failure no summary is stored and the
 * client falls back. A second `turn/end` that arrives while a summary is still
 * being generated is never dropped: it marks the session dirty and the engine
 * reruns once with the newest reply.
 */
import { normalizeConfig, DEFAULT_CONFIG, type NotifierConfig, type SummaryModelConfig } from '../shared/config.ts'

export interface VolatileLike<T = unknown> {
  get(): T
}

export interface SessionEventLike {
  readonly type?: string
}

export interface SessionLike {
  readonly id: string
  deriveMessages(): ReadonlyArray<{
    readonly role: string
    readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>
  }>
}

export interface HostContextLike {
  on(event: string, handler: (...args: unknown[]) => void): () => void
  get(name: string): unknown
  provide(name: string, value: unknown): void
}

export interface SummaryEntry {
  readonly sessionId: string
  readonly text: string
  readonly at: number
  /** Bumps on every stored summary; the client waits for one beyond its peek. */
  readonly generation: number
}

export interface LlmRuntimeLike {
  stream(options: {
    provider: string
    model: string
    messages: ReadonlyArray<{
      readonly role: 'user'
      readonly content: ReadonlyArray<{ readonly type: 'text'; readonly text: string }>
    }>
    system?: string
    maxTokens?: number
  }): AsyncIterable<{ type: string; text?: string; reason?: { kind: string; failure?: { message?: string } } }>
}

const LLM_SERVICE = 'llm'
/** The source reply is capped before it leaves the host for the model. */
const SOURCE_CHAR_LIMIT = 4000
/**
 * The built-in prompt when the user has not set one. Addressed to the user
 * personally (the notification speaks to them), not a third-person digest.
 */
/**
 * Built-in prompts per UI language (the summary follows the interface language
 * automatically; a custom prompt always wins and controls language itself).
 */
export const DEFAULT_SUMMARY_PROMPT_ZH = '把这段 AI 助手的回复改写成一句直接说给用户本人听的通知：用"你"称呼用户，一句话告诉他结果或需要他知道的事。不超过 20 个字，只输出这一句话；自然直接，禁止客观转述，不加前缀、引号或解释。'
export const DEFAULT_SUMMARY_PROMPT_EN = 'Rewrite this AI assistant reply as one short sentence addressed directly to the user: the outcome and anything they should know. Under 15 words; output only that sentence, natural and direct — no third-person phrasing, prefixes, quotes, or explanations.'
export type SummaryLanguage = 'zh' | 'en'
const SUMMARY_MAX_TOKENS = 300
/** Long-poll ceiling regardless of what the client asks for. */
const MAX_WAIT_CAP_MS = 8_000
const POLL_INTERVAL_MS = 250
/** LRU bound for stored summaries; the Map's insertion order is the recency order. */
const MAX_SUMMARIES = 200

/** Latest text-bearing assistant message of the session; `''` when none. */
export function lastAssistantText(session: SessionLike): string {
  try {
    const messages = session.deriveMessages()
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!
      if (message.role !== 'assistant') continue
      const text = message.content.filter(part => part.type === 'text').map(part => part.text ?? '').join('')
      if (text.trim() !== '') return text
    }
  } catch {
    // A derive failure degrades to no summary.
  }
  return ''
}

async function summarize(llm: LlmRuntimeLike, model: SummaryModelConfig, source: string, system: string): Promise<string> {
  const stream = llm.stream({
    provider: model.provider,
    model: model.model,
    messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: source.slice(0, SOURCE_CHAR_LIMIT) }] }],
    system,
    maxTokens: SUMMARY_MAX_TOKENS,
  })
  let text = ''
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    else if (chunk.type === 'finish' && chunk.reason !== undefined
      && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
      throw new Error(chunk.reason.failure?.message ?? 'summary stream failed')
    }
  }
  return text.trim()
}

/** Resolve the effective prompt: the user's custom one wins over the built-in. */
function effectivePrompt(config: NotifierConfig, language: SummaryLanguage): string {
  const builtIn = language === 'en' ? DEFAULT_SUMMARY_PROMPT_EN : DEFAULT_SUMMARY_PROMPT_ZH
  return config.summaryPrompt ?? builtIn
}

export class SummaryEngine {
  readonly #ctx: HostContextLike
  readonly #configRef: VolatileLike | undefined
  readonly #now: () => number
  readonly #summaries = new Map<string, SummaryEntry>()
  readonly #generations = new Map<string, number>()
  readonly #inFlight = new Set<string>()
  readonly #dirty = new Set<string>()
  #language: SummaryLanguage = 'zh'

  constructor(ctx: HostContextLike, configRef: VolatileLike | undefined, now: () => number = Date.now) {
    this.#ctx = ctx
    this.#configRef = configRef
    this.#now = now
    this.#install()
  }

  /** The UI language summaries should be written in (defaults to Chinese). */
  setLocale(language: SummaryLanguage): void {
    this.#language = language === 'en' ? 'en' : 'zh'
  }

  #readConfig(): NotifierConfig {
    if (this.#configRef === undefined) return DEFAULT_CONFIG
    try {
      return normalizeConfig(this.#configRef.get())
    } catch {
      return DEFAULT_CONFIG
    }
  }

  #install(): void {
    this.#ctx.on('session/event', (...args: unknown[]) => {
      const session = args[0] as SessionLike | undefined
      const event = args[1] as SessionEventLike | undefined
      if (session === undefined || typeof session.id !== 'string' || typeof session.deriveMessages !== 'function') return
      if (event === undefined || event.type !== 'turn/end') return
      this.#onTurnEnd(session)
    })
  }

  #onTurnEnd(session: SessionLike): void {
    const config = this.#readConfig()
    if (config.bodyMode !== 'llm-summary' || config.summaryModel === undefined) return
    const sessionId = session.id
    // A newer turn while a summary is still generating must not be dropped:
    // mark dirty and rerun with the newest reply once the current run settles.
    if (this.#inFlight.has(sessionId)) {
      this.#dirty.add(sessionId)
      return
    }
    void this.#run(session)
  }

  async #run(session: SessionLike): Promise<void> {
    const sessionId = session.id
    this.#inFlight.add(sessionId)
    try {
      do {
        this.#dirty.delete(sessionId)
        const source = lastAssistantText(session)
        if (source === '') return
        const llm = this.#ctx.get(LLM_SERVICE) as LlmRuntimeLike | undefined
        if (llm === undefined || typeof llm.stream !== 'function') return
        const config = this.#readConfig()
        if (config.summaryModel === undefined) return
        const text = await summarize(llm, config.summaryModel, source, effectivePrompt(config, this.#language))
        if (text !== '') this.#store(sessionId, text)
      } while (this.#dirty.has(sessionId))
    } catch {
      // Any summary failure degrades to the client-side reply preview.
    } finally {
      this.#inFlight.delete(sessionId)
    }
  }

  #store(sessionId: string, text: string): void {
    const generation = (this.#generations.get(sessionId) ?? 0) + 1
    const entry: SummaryEntry = { sessionId, text, at: this.#now(), generation }
    this.#summaries.set(sessionId, entry)
    this.#generations.set(sessionId, generation)
    // LRU: drop the oldest entries beyond the bound (never the one just stored).
    while (this.#summaries.size > MAX_SUMMARIES) {
      const oldest = this.#summaries.keys().next().value
      if (oldest === undefined || oldest === sessionId) break
      this.#summaries.delete(oldest)
    }
  }

  /**
   * Return the session's newest summary once its generation reaches
   * `minGeneration`, long-polling up to `maxWaitMs` (capped). On timeout the
   * newest known entry is returned with its own generation, so the client can
   * tell "fresh" from "stale" and fall back.
   */
  async getSummary(sessionId: string, minGeneration: number, maxWaitMs: number): Promise<SummaryEntry> {
    const deadline = this.#now() + Math.min(Math.max(maxWaitMs, 0), MAX_WAIT_CAP_MS)
    for (;;) {
      const entry = this.#summaries.get(sessionId)
      const generation = this.#generations.get(sessionId) ?? 0
      if (entry !== undefined && generation >= minGeneration) return entry
      if (this.#now() >= deadline) {
        return entry ?? { sessionId, text: '', at: 0, generation }
      }
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
    }
  }
}
