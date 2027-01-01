/** Retain visible replies per (session, turn) with a short TTL. Generation runs on demand for an exact turn. */
import { normalizeConfig, DEFAULT_CONFIG, type NotifierConfig, type SummaryModelConfig } from '../shared/config.ts'
import type { SummaryEntry } from '../shared/rpc.ts'

export interface VolatileLike<T = unknown> {
  get(): T
}

interface SessionEventLike {
  type: string
  data?: {
    turn?: number
    reason?: { kind?: string }
    message?: { content?: ReadonlyArray<{ type: string; text?: string }> }
  }
}

export interface HostContextLike {
  on(event: string, handler: (...args: unknown[]) => void): () => void
  effect?(callback: () => () => void, label?: string): void
  get(name: string): unknown
  provide(name: string, value: unknown): void
}

export interface LlmRuntimeLike {
  stream(options: {
    provider: string
    model: string
    messages: ReadonlyArray<{
      readonly role: 'user'
      readonly content: ReadonlyArray<{ readonly type: 'text'; readonly text: string }>
    }>
    signal: AbortSignal
    system?: string
    maxTokens?: number
  }): AsyncIterable<{ type: string; text?: string; reason?: { kind: string } }>
}

const SOURCE_CHAR_LIMIT = 4000
const MAX_SESSIONS = 200
const MAX_WAIT_MS = 6000
const SOURCE_TTL_MS = 60_000
export const DEFAULT_SUMMARY_PROMPT_ZH = '把这段 AI 助手的回复改写成一句直接说给用户本人听的通知：用"你"称呼用户，一句话告诉他结果或需要他知道的事。不超过 20 个字，只输出这一句话；自然直接，禁止客观转述，不加前缀、引号或解释。'
export const DEFAULT_SUMMARY_PROMPT_EN = 'Rewrite this AI assistant reply as one short sentence addressed directly to the user: the outcome and anything they should know. Under 15 words; output only that sentence, natural and direct — no third-person phrasing, prefixes, quotes, or explanations.'
export type SummaryLanguage = 'zh' | 'en'
const SUMMARY_MAX_TOKENS = 300

interface Reply {
  turn: number
  source: string
  kind?: 'completed' | 'failed'
  model: SummaryModelConfig
  prompt?: string
  expiry?: ReturnType<typeof setTimeout>
  work?: Promise<SummaryEntry>
  controller?: AbortController
  result?: SummaryEntry
}

function enabled(config: NotifierConfig): config is NotifierConfig & { summaryModel: SummaryModelConfig } {
  return config.enabled && config.bodyMode === 'llm-summary' && config.summaryModel !== undefined
    && (config.events.completed || config.events.failed)
}

function matches(reply: Reply, config: NotifierConfig): boolean {
  return enabled(config) && (reply.kind === undefined || config.events[reply.kind])
    && config.summaryModel.provider === reply.model.provider && config.summaryModel.model === reply.model.model
    && config.summaryPrompt === reply.prompt
}

async function summarize(llm: LlmRuntimeLike, reply: Reply, language: SummaryLanguage, signal: AbortSignal): Promise<string> {
  const stream = llm.stream({
    ...reply.model,
    messages: [{ role: 'user', content: [{ type: 'text', text: reply.source }] }],
    system: reply.prompt ?? (language === 'en' ? DEFAULT_SUMMARY_PROMPT_EN : DEFAULT_SUMMARY_PROMPT_ZH),
    maxTokens: SUMMARY_MAX_TOKENS,
    signal,
  })
  let text = ''
  for await (const chunk of stream) {
    if (signal.aborted) return ''
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    if (chunk.type === 'finish' && (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted')) return ''
  }
  return text.trim()
}

export class SummaryEngine {
  readonly #ctx: HostContextLike
  readonly #configRef: VolatileLike | undefined
  readonly #replies = new Map<string, Reply>()
  #language: SummaryLanguage = 'zh'

  constructor(ctx: HostContextLike, configRef: VolatileLike | undefined) {
    this.#ctx = ctx
    this.#configRef = configRef
    ctx.on('session/event', (session, event) => {
      const id = (session as { id?: string } | undefined)?.id
      if (typeof id === 'string' && event) this.#observe(id, event as SessionEventLike)
    })
    ctx.on('loader/volatile-update', () => {
      const config = this.#config()
      for (const [id, reply] of this.#replies) {
        if (!matches(reply, config)) this.#forget(id)
      }
    })
    ctx.effect?.(() => () => {
      for (const id of this.#replies.keys()) this.#forget(id)
    }, 'dsh-lite-notify: discard pending summaries')
  }

  setLocale(language: SummaryLanguage): void {
    this.#language = language
  }

  #config(): NotifierConfig {
    try {
      return normalizeConfig(this.#configRef?.get())
    } catch {
      return DEFAULT_CONFIG
    }
  }

  #forget(id: string): void {
    const reply = this.#replies.get(id)
    if (!reply) return
    this.#replies.delete(id)
    clearTimeout(reply.expiry)
    reply.controller?.abort()
    reply.source = ''
  }

  #forgetSession(sessionId: string): void {
    const prefix = `${sessionId}\n`
    for (const key of [...this.#replies.keys()]) {
      if (key.startsWith(prefix)) this.#forget(key)
    }
  }

  #observe(id: string, event: SessionEventLike): void {
    // A starting next turn must NOT discard the just-completed turn's reply:
    // notifications debounce by 800ms and often fire after the next turn starts.
    if (event.type === 'turn/start') return
    if (event.type !== 'assistant/message' && event.type !== 'turn/end') return
    const turn = event.data?.turn
    const config = this.#config()
    if (turn === undefined || !Number.isSafeInteger(turn) || turn <= 0) return
    if (!enabled(config)) return this.#forgetSession(id)
    const key = `${id}\n${turn}`
    const previous = this.#replies.get(key)
    if (event.type === 'assistant/message') {
      // Text blocks from the actual message event belong to this turn even
      // when the next turn has already started in the session's derived log.
      const content = event.data?.message?.content
      if (!Array.isArray(content)) return
      const source = content.filter(part => part?.type === 'text' && typeof part.text === 'string')
        .map(part => part.text).join('').trim().slice(0, SOURCE_CHAR_LIMIT)
      if (!source && previous !== undefined) return
      this.#forget(key)
      if (!source) return
      this.#replies.set(key, { turn, source, model: config.summaryModel, prompt: config.summaryPrompt })
      if (this.#replies.size > MAX_SESSIONS) this.#forget(this.#replies.keys().next().value!)
      return
    }
    const kind = event.data?.reason?.kind === 'error' ? 'failed' : 'completed'
    if (previous === undefined || !config.events[kind] || !matches(previous, config)) return this.#forget(key)
    previous.kind = kind
    // A suppressed or merged event should not retain its original text indefinitely.
    clearTimeout(previous.expiry)
    previous.expiry = setTimeout(() => {
      if (this.#replies.get(key) === previous) this.#forget(key)
    }, SOURCE_TTL_MS)
    previous.expiry.unref()
  }

  /** Cache hits return immediately. A zero budget is a read-only lookup. */
  async getSummary(sessionId: string, turn: number, maxWaitMs: number): Promise<SummaryEntry> {
    const empty = { sessionId, turn, text: '', at: 0 }
    const reply = this.#replies.get(`${sessionId}\n${turn}`)
    if (!reply || reply.turn !== turn || !reply.kind || !matches(reply, this.#config())) return empty
    if (reply.result) return reply.result
    if (!Number.isFinite(maxWaitMs) || maxWaitMs <= 0) return empty
    if (!reply.work) {
      reply.work = this.#generate(sessionId, reply, empty, Math.min(MAX_WAIT_MS, maxWaitMs))
    }
    return reply.work
  }

  async #generate(sessionId: string, reply: Reply, empty: SummaryEntry, budget: number): Promise<SummaryEntry> {
    const controller = new AbortController()
    reply.controller = controller
    const timeout = setTimeout(() => controller.abort(), budget)
    const aborted = new Promise<string>(resolve => {
      controller.signal.addEventListener('abort', () => resolve(''), { once: true })
    })
    try {
      const llm = this.#ctx.get('llm') as LlmRuntimeLike | undefined
      if (!llm || typeof llm.stream !== 'function') return empty
      const task = summarize(llm, reply, this.#language, controller.signal)
      const text = await Promise.race([task, aborted])
      if (!text || controller.signal.aborted || this.#replies.get(`${sessionId}\n${reply.turn}`) !== reply || !matches(reply, this.#config())) return empty
      reply.result = { sessionId, turn: reply.turn, text, at: Date.now() }
      reply.source = ''
      return reply.result
    } catch {
      return empty
    } finally {
      clearTimeout(timeout)
      // Keep source text until TTL only when generation failed so the same turn can retry;
      // never cache an empty work promise permanently. Successful results cache `result`.
      if (!reply.result) reply.work = undefined
      if (reply.result) reply.source = ''
      reply.controller = undefined
    }
  }
}
