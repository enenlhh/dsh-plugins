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
import type { HostObservable, SessionStatusSnapshotLike, SessionsLike } from './types.ts'
import type { NotifierSettingsScope } from './settings-scope.ts'

/** Quiet window that merges bursts of events into one notification. */
export const DEBOUNCE_MS = 800

/** Per-session quiet window between waiting-for-you notifications. */
export const WAITING_COOLDOWN_MS = 60_000

export interface NotifierChannels {
  notify(dispatch: {
    kind: string
    sessionId: string
    title: string
    workspace?: string
    waitingOthers?: number
    preview?: string
    bodyMode: import('../shared/config.ts').NotificationBodyMode
  }): void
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
  status: HostObservable<SessionStatusSnapshotLike>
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

export class NotifierStore {
  readonly #deps: NotifierStoreDeps
  #previous: ReadonlyMap<string, SessionFacts> = new Map()
  #queue: NotifierEvent[] = []
  /** Waiting events that arrived while focused, keyed by session; latest wins. */
  #sticky = new Map<string, NotifierEvent>()
  #lastWaitingNotifyAt = new Map<string, number>()
  #cancelFlush: (() => void) | undefined
  #disposers: Array<() => void> = []
  #done = false

  constructor(deps: NotifierStoreDeps) {
    this.#deps = deps
  }

  /** Install every subscription; returns the idempotent disposer. */
  start(): () => void {
    const { status, settings, env } = this.#deps
    // The Session list is only read at flush time for notification text, so it
    // needs no subscription here.
    this.#disposers = [
      status.subscribe(() => { this.onStatus(false) }),
      settings.subscribe(() => { this.publishAttention() }),
      env.onFocusChange(() => { this.#onFocusChange() }),
    ]
    this.onStatus(true)
    return () => { this.dispose() }
  }

  /** Re-read gated state after the settings scope appears or changes. */
  refresh(): void {
    this.publishAttention()
  }

  dispose(): void {
    if (this.#done) return
    this.#done = true
    this.#cancelFlush?.()
    this.#cancelFlush = undefined
    for (const dispose of this.#disposers) dispose()
    this.#disposers = []
    this.#queue = []
    this.#sticky = new Map()
    this.#lastWaitingNotifyAt = new Map()
    this.#deps.channels.setAttention(false, 0)
  }

  config(): NotifierConfig {
    return this.#deps.settings.getSnapshot().value ?? DEFAULT_CONFIG
  }

  onStatus(baseline: boolean): void {
    if (this.#done) return
    const previous = this.#previous
    const next = factsOf(this.#deps.status.getSnapshot())
    const events = diffFacts(previous, next, { baseline })
    this.#previous = next
    const config = this.config()
    const now = this.#deps.env.now()
    // Sessions that left the table (closed, archived, unloaded) drop their
    // sticky entry and cooldown so nothing stale resurfaces later.
    for (const sessionId of previous.keys()) {
      if (next.has(sessionId)) continue
      this.#sticky.delete(sessionId)
      this.#lastWaitingNotifyAt.delete(sessionId)
    }
    for (const [sessionId, facts] of next) {
      if (facts.pendingKey === undefined) {
        // Answered or gone: the cooldown and the sticky entry lose meaning.
        this.#sticky.delete(sessionId)
        this.#lastWaitingNotifyAt.delete(sessionId)
        continue
      }
      const kind = eventKindOfInteraction(facts.pendingKind)
      if (!this.enabledFor(config, { kind, sessionId })) continue
      const last = this.#lastWaitingNotifyAt.get(sessionId)
      // A still-pending session reminds again once its quiet window has expired.
      if (last !== undefined && now - last >= WAITING_COOLDOWN_MS) {
        events.push({ kind, sessionId })
      }
    }
    if (events.length > 0) {
      this.#queue.push(...events)
      if (this.#cancelFlush === undefined) {
        this.#cancelFlush = this.#deps.env.schedule(() => {
          this.#cancelFlush = undefined
          this.flush()
        }, DEBOUNCE_MS)
      }
    }
    this.publishAttention()
  }

  #onFocusChange(): void {
    if (this.#done) return
    // Leaving the window is the moment sticky waiting events finally speak.
    if (!this.#deps.env.viewVisible() && (this.#sticky.size > 0 || this.#queue.length > 0)) this.flush()
    this.publishAttention()
  }

  #isWaiting(kind: NotifierEventKind): boolean {
    return PRIORITY[kind] === 1
  }

  /** Deliver at most one notification for the queued burst. */
  flush(): void {
    const queue = this.#queue
    this.#queue = []
    const config = this.config()
    if (!config.enabled || (queue.length === 0 && this.#sticky.size === 0)) return
    if (config.condition === 'unfocused' && this.#deps.env.viewVisible()) {
      // The user is present: drop completions, keep waiting events sticky.
      for (const event of queue) {
        if (this.#isWaiting(event.kind)) this.#sticky.set(event.sessionId, event)
      }
      return
    }
    // Newest observation per session: queued events supersede sticky ones.
    const pool = new Map(this.#sticky)
    for (const event of queue) pool.set(event.sessionId, event)
    const now = this.#deps.env.now()
    const ordered = [...pool.values()].sort((left, right) => PRIORITY[right.kind] - PRIORITY[left.kind])
    const cooling = (event: NotifierEvent): boolean => {
      if (!this.#isWaiting(event.kind)) return false
      const last = this.#lastWaitingNotifyAt.get(event.sessionId)
      return last !== undefined && now - last < WAITING_COOLDOWN_MS
    }
    // Array.sort is stable, so equal-priority events keep their arrival order.
    const candidate = ordered.find(event => this.enabledFor(config, event) && !cooling(event))
    if (candidate === undefined) {
      // Everything enabled is cooling down: keep the waiting events sticky so
      // the expired cooldown or the next unfocused moment surfaces them.
      this.#sticky = new Map([...pool.entries()].filter(([, event]) => this.#isWaiting(event.kind)))
      return
    }
    const waitingSessions = new Set(
      ordered.filter(event => this.#isWaiting(event.kind) && this.enabledFor(config, event)).map(event => event.sessionId),
    )
    const waitingOthers = waitingSessions.has(candidate.sessionId) ? waitingSessions.size - 1 : waitingSessions.size
    if (this.#isWaiting(candidate.kind)) this.#lastWaitingNotifyAt.set(candidate.sessionId, now)
    pool.delete(candidate.sessionId)
    this.#sticky = new Map([...pool.entries()].filter(([, event]) => this.#isWaiting(event.kind)))
    const summary = this.#deps.sessions.list.getSnapshot().byId[candidate.sessionId]
    const cwd = summary?.cwd
    // The preview doubles as the llm-summary fallback when no fresh summary
    // arrives, so both non-name modes carry it.
    const preview = config.bodyMode !== 'session-name' ? this.#readPreview(candidate.sessionId) : undefined
    this.#deps.channels.notify({
      kind: candidate.kind,
      sessionId: candidate.sessionId,
      title: summary?.displayTitle ?? '',
      workspace: cwd === undefined ? undefined : basenameOf(cwd),
      ...(preview !== undefined && preview !== '' ? { preview } : {}),
      bodyMode: config.bodyMode,
      ...(waitingOthers > 0 ? { waitingOthers } : {}),
    })
  }

  /** The turnOutline preview the platform computed for the session, if covered. */
  #readPreview(sessionId: string): string {
    const projection = this.#deps.sessions.list.getSnapshot().projectionsBySession?.[sessionId]
    const turns = projection?.values?.turnOutline
    return turns?.at(-1)?.response ?? ''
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
