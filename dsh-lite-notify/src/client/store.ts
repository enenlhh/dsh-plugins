/**
 * The notifier brain: watch the `uiSession:sessionStatus` table, diff it into
 * events, and deliver one merged notification per burst.
 *
 * Anti-disturbance defaults:
 *
 * - notifications fire only while the window is unfocused (or always, when
 *   configured). Events that arrive while focused are dropped — except
 *   waiting-for-you events, which stay sticky and surface on the next unfocused
 *   moment: an approval must not be lost because it fired while you were still
 *   looking;
 * - one notification per burst, waiting-for-you priority first, with the number
 *   of other waiting sessions folded into the body;
 * - a per-session quiet window keeps approval retry storms from spamming, while
 *   a still-pending session reminds again once the window has expired.
 */
import { diffFacts, eventKindOfInteraction, factsOf, PRIORITY, type NotifierEvent, type NotifierEventKind, type SessionFacts } from './diff.ts'
import { DEFAULT_CONFIG, type NotifierConfig } from '../shared/config.ts'
import type { SessionStatusTableLike, SessionsLike } from './types.ts'
import type { NotifierSettingsScope } from './settings-scope.ts'

/** Quiet window that merges bursts of events into one notification. */
export const DEBOUNCE_MS = 800

/** Per-session quiet window between waiting-for-you notifications. */
export const WAITING_COOLDOWN_MS = 60_000

export interface NotifierChannels {
  notify(dispatch: {
    kind: NotifierEventKind
    sessionId: string
    turn?: number
    title: string
    workspace?: string
    waitingOthers?: number
    preview?: string
    bodyMode: import('../shared/config.ts').NotificationBodyMode
  }, stillCurrent: () => boolean): void
  setAttention(active: boolean, count: number): void
}

export interface NotifierEnv {
  now(): number
  /** Whether the page is visible and focused, the same test session-status uses. */
  viewVisible(): boolean
  /** Debounce timer; returns its canceller. */
  schedule(callback: () => void, ms: number): () => void
  /** Window focus and page visibility changes. */
  onFocusChange(callback: () => void): () => void
}

export interface NotifierStoreDeps {
  status: SessionStatusTableLike
  sessions: SessionsLike
  settings: NotifierSettingsScope
  channels: NotifierChannels
  env: NotifierEnv
}

function basenameOf(cwd: string): string {
  const trimmed = cwd.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  return index === -1 ? trimmed : trimmed.slice(index + 1)
}

interface WaitingReminder extends NotifierEvent {
  pendingKey: string
  lastSent?: number
  phase: 'initial' | 'repeat' | 'done'
}

interface Completion extends NotifierEvent {
  turn?: number
}

export class NotifierStore {
  readonly #deps: NotifierStoreDeps
  #previous: ReadonlyMap<string, SessionFacts> = new Map()
  readonly #completions = new Map<string, Completion>()
  readonly #waiting = new Map<string, WaitingReminder>()
  #cancelFlush: (() => void) | undefined
  #cancelReminder: (() => void) | undefined
  #disposers: Array<() => void> = []
  #done = false

  constructor(deps: NotifierStoreDeps) {
    this.#deps = deps
  }

  start(): () => void {
    const { status, settings, env } = this.#deps
    this.#disposers = [
      status.subscribe(() => { this.onStatus(false) }),
      settings.subscribe(() => { this.refresh() }),
      env.onFocusChange(() => { this.#onFocusChange() }),
    ]
    // A second unread turn can update the reading record without changing
    // either boolean in the public table.
    const reading = status.reading?.state
    if (reading) this.#disposers.push(reading.subscribe(() => { this.onStatus(false) }))
    this.onStatus(true)
    return () => { this.dispose() }
  }

  refresh(): void {
    if (this.#done) return
    const config = this.config()
    for (const [id, event] of this.#completions) {
      if (!this.#canDeliver(config) || !this.enabledFor(config, event)) this.#completions.delete(id)
    }
    const changed = this.#syncWaiting(config)
    if (changed) this.#scheduleFlush()
    this.#scheduleReminder()
    this.publishAttention()
  }

  dispose(): void {
    if (this.#done) return
    this.#done = true
    this.#cancelFlush?.()
    this.#cancelReminder?.()
    for (const dispose of this.#disposers) dispose()
    this.#disposers = []
    this.#completions.clear()
    this.#waiting.clear()
    this.#deps.channels.setAttention(false, 0)
  }

  config(): NotifierConfig {
    return this.#deps.settings.getSnapshot().value ?? DEFAULT_CONFIG
  }

  #canDeliver(config: NotifierConfig): boolean {
    return config.enabled && (config.condition === 'always' || !this.#deps.env.viewVisible())
  }

  #facts(): Map<string, SessionFacts> {
    const status = this.#deps.status
    return factsOf(status.getSnapshot(), status.reading?.state?.getSnapshot().items)
  }

  #outline(sessionId: string) {
    return this.#outlineEntry(sessionId)
  }

  /** Find the outline entry for a specific turn, or the latest entry when turn is omitted. */
  #outlineEntry(sessionId: string, turn?: number) {
    const list = this.#deps.sessions.list.getSnapshot().projectionsBySession?.[sessionId]?.values?.turnOutline
    if (list === undefined || turn === undefined) return turn === undefined ? list?.at(-1) : undefined
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]?.turn === turn) return list[i]
    }
    return undefined
  }

  #turn(sessionId: string, facts: SessionFacts): number | undefined {
    if (facts.completedTurn !== undefined) {
      const turn = facts.completedTurn
      return Number.isSafeInteger(turn) && turn > 0 ? turn : undefined
    }
    // Fallback without completedTurn: never treat an in-progress turn with an
    // empty response as the just-completed turn.
    const last = this.#outline(sessionId)
    const turn = last?.turn
    const hasResponse = typeof last?.response === 'string' && last.response.trim() !== ''
    return hasResponse && turn !== undefined && Number.isSafeInteger(turn) && turn > 0 ? turn : undefined
  }

  onStatus(baseline: boolean): void {
    if (this.#done) return
    const next = this.#facts()
    const events = diffFacts(this.#previous, next, { baseline })
    this.#previous = next
    const config = this.config()
    this.#syncWaiting(config)
    for (const event of events) {
      if (event.kind !== 'completed' && event.kind !== 'failed') continue
      // Only a live interaction survives a focused arrival. Priority alone
      // says nothing about whether an event can be deferred.
      if (this.#canDeliver(config) && this.enabledFor(config, event)) {
        const turn = this.#turn(event.sessionId, next.get(event.sessionId)!)
        this.#completions.set(event.sessionId, { ...event, turn })
      }
    }
    if (events.length > 0) this.#scheduleFlush()
    this.#scheduleReminder()
    this.publishAttention()
  }

  /** One state machine per live interaction. A replacement inherits the
   * session's cooldown. An answer or departure removes it entirely. */
  #syncWaiting(config: NotifierConfig): boolean {
    let changed = false
    for (const id of this.#waiting.keys()) {
      if (this.#previous.get(id)?.pendingKey === undefined) this.#waiting.delete(id)
    }
    for (const [sessionId, facts] of this.#previous) {
      if (facts.pendingKey === undefined) continue
      const kind = eventKindOfInteraction(facts.pendingKind)
      if (!config.enabled || !this.enabledFor(config, { sessionId, kind })) {
        this.#waiting.delete(sessionId)
        continue
      }
      const prior = this.#waiting.get(sessionId)
      if (prior?.pendingKey === facts.pendingKey && prior.kind === kind) continue
      this.#waiting.set(sessionId, {
        sessionId, kind, pendingKey: facts.pendingKey, lastSent: prior?.lastSent, phase: 'initial',
      })
      changed = true
    }
    return changed
  }

  #scheduleFlush(): void {
    if (this.#cancelFlush !== undefined) return
    this.#cancelFlush = this.#deps.env.schedule(() => {
      this.#cancelFlush = undefined
      this.flush()
    }, DEBOUNCE_MS)
  }

  #scheduleReminder(): void {
    this.#cancelReminder?.()
    this.#cancelReminder = undefined
    if (this.#done || !this.#canDeliver(this.config())) return
    let deadline = Infinity
    for (const event of this.#waiting.values()) {
      if (event.phase !== 'done' && event.lastSent !== undefined) {
        deadline = Math.min(deadline, event.lastSent + WAITING_COOLDOWN_MS)
      }
    }
    if (deadline === Infinity) return
    this.#cancelReminder = this.#deps.env.schedule(() => {
      this.#cancelReminder = undefined
      this.flush()
    }, Math.max(0, deadline - this.#deps.env.now()))
  }

  #onFocusChange(): void {
    if (this.#done) return
    if (!this.#canDeliver(this.config())) {
      this.#completions.clear()
      this.#scheduleReminder()
    } else if (this.#waiting.size > 0) {
      this.flush()
    }
    this.publishAttention()
  }

  #currentCompletion(event: Completion, config: NotifierConfig): boolean {
    const row = this.#deps.status.getSnapshot().get(event.sessionId)
    if (this.#done || !this.#canDeliver(config) || !this.enabledFor(config, event) ||
      !row?.completionUnread || row.completionFailed !== (event.kind === 'failed')) return false
    const facts = this.#previous.get(event.sessionId)
    return facts !== undefined && (event.turn === undefined || event.turn === this.#turn(event.sessionId, facts))
  }

  /** Merge due reminders and unread completions, checking current state at delivery. */
  flush(): void {
    if (this.#done) return
    this.#cancelFlush?.()
    this.#cancelFlush = undefined
    const config = this.config()
    const completions = [...this.#completions.values()]
    this.#completions.clear()
    if (!this.#canDeliver(config)) return
    const now = this.#deps.env.now()
    const status = this.#deps.status.getSnapshot()
    const due: WaitingReminder[] = []
    for (const [id, event] of this.#waiting) {
      const current = status.get(id)?.pendingInteraction
      if (current?.key !== event.pendingKey || eventKindOfInteraction(current.kind) !== event.kind ||
        !this.enabledFor(config, event)) {
        this.#waiting.delete(id)
      } else if (event.phase !== 'done' &&
        (event.lastSent === undefined || now - event.lastSent >= WAITING_COOLDOWN_MS)) {
        due.push(event)
      }
    }

    const candidate = due[0] ?? completions
      .filter(event => this.#currentCompletion(event, config))
      .sort((a, b) => PRIORITY[b.kind] - PRIORITY[a.kind])[0]
    // Other due interactions were included in the merged notification too.
    for (const event of due) {
      event.lastSent = now
      event.phase = event.phase === 'initial' ? 'repeat' : 'done'
    }
    this.#scheduleReminder()
    if (candidate === undefined) return
    const { sessionId, kind } = candidate
    const waitingOthers = this.#waiting.size - (this.#waiting.has(sessionId) ? 1 : 0)
    const summary = this.#deps.sessions.list.getSnapshot().byId[sessionId]
    const turn = 'turn' in candidate ? candidate.turn : undefined
    // Look up by the exact completed turn so a rapidly started next turn cannot
    // erase this turn's reply preview during the debounce window.
    const entry = this.#outlineEntry(sessionId, turn)
    const preview = config.bodyMode !== 'session-name' && (turn === undefined || entry !== undefined)
      ? entry?.response : undefined
    this.#deps.channels.notify({
      kind, sessionId,
      title: summary?.displayTitle ?? '',
      workspace: summary?.cwd === undefined ? undefined : basenameOf(summary.cwd),
      ...(preview ? { preview } : {}),
      bodyMode: config.bodyMode,
      ...(config.bodyMode === 'llm-summary' && config.summaryModel && turn !== undefined ? { turn } : {}),
      ...(waitingOthers > 0 ? { waitingOthers } : {}),
    }, () => {
      if (this.#done) return false
      const current = this.config()
      if (current.bodyMode !== config.bodyMode) return false
      if (!('pendingKey' in candidate)) return this.#currentCompletion(candidate, current)
      // Waiting reminders (approval/question/plan) stay current while the same
      // interaction is still pending and delivery is still allowed.
      const pending = this.#deps.status.getSnapshot().get(candidate.sessionId)?.pendingInteraction
      return this.#canDeliver(current) && this.enabledFor(current, candidate) &&
        pending !== undefined && pending.key === candidate.pendingKey &&
        eventKindOfInteraction(pending.kind) === candidate.kind
    })
  }

  enabledFor(config: NotifierConfig, event: NotifierEvent): boolean {
    switch (event.kind) {
      case 'completed': return config.events.completed
      case 'failed': return config.events.failed
      case 'approval': return config.events.approval
      // Questions, plan reviews, and unknown pending domains share one switch.
      default: return config.events.question
    }
  }

  /** Sessions that need the user, for the title-flash count. */
  publishAttention(): void {
    if (this.#done) return
    const config = this.config()
    let count = 0
    for (const facts of this.#previous.values()) {
      if (facts.unread && (facts.failed ? config.events.failed : config.events.completed)) count += 1
      else if (facts.pendingKey !== undefined
        && this.enabledFor(config, { kind: eventKindOfInteraction(facts.pendingKind), sessionId: '' })) count += 1
    }
    const active = config.enabled && config.titleFlash && count > 0
      && (config.condition === 'always' || !this.#deps.env.viewVisible())
    this.#deps.channels.setAttention(active, count)
  }
}
