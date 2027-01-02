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
import type { SessionListStateLike, SessionProjectionValuesLike, SessionStatusTableLike, SessionsLike } from './types.ts'
import type { NotifierSettingsScope } from './settings-scope.ts'

/** Quiet window that merges bursts of events into one notification. */
export const DEBOUNCE_MS = 800

/** Per-session quiet window between waiting-for-you notifications. */
export const WAITING_COOLDOWN_MS = 60_000

export type GoalActivation = 'armed' | 'disarmed'

/** Live process-local continuation state of one exact durable goal revision. */
export interface GoalActivationRef {
  readonly id: string
  readonly revision: number
  readonly activation: GoalActivation
}

/** One live activation edge; `goal` is absent when the session has no current goal. */
export interface GoalActivityChange {
  readonly sessionId: string
  readonly goal?: GoalActivationRef
}

/**
 * Optional goal read face. A deployment without goals simply has no automatic
 * continuation to wait for, so the notifier treats the face as absent rather
 * than requiring it.
 */
export interface NotifierGoalActivity {
  read(sessionId: string): Promise<GoalActivationRef | undefined>
  subscribe(listener: (change: GoalActivityChange) => void): () => void
}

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
  goals?: NotifierGoalActivity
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
  readonly #goalActivation = new Map<string, GoalActivationRef>()
  readonly #goalReads = new Set<string>()
  #attention: readonly [boolean, number] | undefined
  #cancelFlush: (() => void) | undefined
  #cancelReminder: (() => void) | undefined
  #disposers: Array<() => void> = []
  #done = false

  constructor(deps: NotifierStoreDeps) {
    this.#deps = deps
  }

  start(): () => void {
    const { status, settings, env, sessions, goals } = this.#deps
    this.#disposers = [
      status.subscribe(() => { this.onStatus(false) }),
      sessions.list.subscribe(() => { this.onList() }),
      settings.subscribe(() => { this.refresh() }),
      env.onFocusChange(() => { this.#onFocusChange() }),
    ]
    // A second unread turn can update the reading record without changing
    // either boolean in the public table.
    const reading = status.reading?.state
    if (reading) this.#disposers.push(reading.subscribe(() => { this.onStatus(false) }))
    if (goals) this.#disposers.push(goals.subscribe(change => { this.#onGoalChange(change) }))
    this.onStatus(true)
    return () => { this.dispose() }
  }

  refresh(): void {
    if (this.#done) return
    const config = this.config()
    for (const [id, event] of this.#completions) {
      if (!this.#canDeliver(config) || !this.enabledFor(config, event)) this.#completions.delete(id)
    }
    if (this.#completions.size > 0) this.#scheduleFlush()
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
    this.#goalActivation.clear()
    this.#goalReads.clear()
    this.#attention = undefined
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
    const list = this.#deps.sessions.list.getSnapshot()
    this.#syncWaiting(config)
    for (const event of events) {
      if (event.kind !== 'completed' && event.kind !== 'failed') continue
      // A subagent's turn is part of its parent conversation, not a finished
      // conversation of its own. Only root sessions may raise a completion.
      if (list.byId[event.sessionId]?.origin === 'subagent') continue
      // Only a live interaction survives a focused arrival. Priority alone
      // says nothing about whether an event can be deferred.
      if (this.#canDeliver(config) && this.enabledFor(config, event)) {
        const turn = this.#turn(event.sessionId, next.get(event.sessionId)!)
        this.#completions.set(event.sessionId, { ...event, turn })
      }
    }
    if (events.length > 0 || this.#completions.size > 0) this.#scheduleFlush()
    this.#scheduleReminder()
    this.publishAttention()
  }

  /** The session list carries the inbox, goal and delegation facts quiescence depends on. */
  onList(): void {
    if (this.#done) return
    if (this.#completions.size > 0) {
      const config = this.config()
      for (const event of this.#completions.values()) {
        if (this.#currentCompletion(event, config) && this.#settled(event.sessionId)) {
          this.#scheduleFlush()
          break
        }
      }
    }
    this.publishAttention()
  }

  #onGoalChange(change: GoalActivityChange): void {
    if (this.#done) return
    if (change.goal === undefined) this.#goalActivation.delete(change.sessionId)
    else this.#goalActivation.set(change.sessionId, change.goal)
    if (this.#completions.size > 0) this.#scheduleFlush()
    this.publishAttention()
  }

  #projectionValues(sessionId: string, list: SessionListStateLike): SessionProjectionValuesLike | undefined {
    return list.projectionsBySession?.[sessionId]?.values ?? list.byId[sessionId]?.projectionValues
  }

  /** Queued input (user, goal round, or a delivered subagent result) is still work to run. */
  #hasQueuedInput(sessionId: string, list: SessionListStateLike): boolean {
    const inbox = this.#projectionValues(sessionId, list)?.inbox
    if (inbox === undefined || inbox === null) return false
    return (inbox['next-turn']?.length ?? 0) + (inbox['next-step']?.length ?? 0) > 0
  }

  /**
   * An active goal continues automatically only while its live process-local
   * activation is `armed`. The durable projection carries the exact ref; the
   * optional goal face answers the live activation and forwards changes.
   */
  #goalContinuing(sessionId: string, list: SessionListStateLike): boolean {
    const goal = this.#projectionValues(sessionId, list)?.goal?.goal
    if (goal === undefined || goal.phase !== 'active') return false
    if (typeof goal.id !== 'string' || typeof goal.revision !== 'number') return false
    const cached = this.#goalActivation.get(sessionId)
    if (cached !== undefined && cached.id === goal.id && cached.revision === goal.revision) {
      return cached.activation === 'armed'
    }
    const goals = this.#deps.goals
    if (goals === undefined) return false
    if (!this.#goalReads.has(sessionId)) {
      this.#goalReads.add(sessionId)
      const fallback: GoalActivationRef = { id: goal.id, revision: goal.revision, activation: 'disarmed' }
      const settle = (result: GoalActivationRef | undefined): void => {
        if (this.#done) return
        this.#goalReads.delete(sessionId)
        this.#goalActivation.set(sessionId, result ?? fallback)
        if (this.#completions.size > 0) this.#scheduleFlush()
        this.publishAttention()
      }
      let pending: Promise<GoalActivationRef | undefined>
      try {
        pending = goals.read(sessionId)
      } catch {
        pending = Promise.resolve(undefined)
      }
      void pending.then(settle, () => { settle(undefined) })
    }
    // Unknown until the authoritative live read settles.
    return true
  }

  /** Subagent sessions whose direct or indirect creator is this session. */
  #descendants(rootId: string, list: SessionListStateLike): Set<string> {
    const children = new Map<string, string[]>()
    for (const row of Object.values(list.byId)) {
      if (row.origin !== 'subagent' || typeof row.parentId !== 'string') continue
      const group = children.get(row.parentId)
      if (group === undefined) children.set(row.parentId, [row.id])
      else group.push(row.id)
    }
    const seen = new Set<string>()
    const stack = [...(children.get(rootId) ?? [])]
    while (stack.length > 0) {
      const id = stack.pop()!
      if (seen.has(id)) continue
      seen.add(id)
      stack.push(...(children.get(id) ?? []))
    }
    return seen
  }

  /** Anything that will still run or already runs makes one session non-quiescent. */
  #sessionBusy(sessionId: string, list: SessionListStateLike): boolean {
    const status = this.#deps.status.getSnapshot().get(sessionId)
    const row = list.byId[sessionId]
    // The status table follows every live Agent; a list row is only a fallback
    // before that Agent establishes its running state.
    if ((status?.running ?? row?.running) === true) return true
    if (this.#hasQueuedInput(sessionId, list)) return true
    return this.#goalContinuing(sessionId, list)
  }

  /** A completion is due only when the conversation and its whole subagent tree are quiescent. */
  #settled(sessionId: string): boolean {
    const list = this.#deps.sessions.list.getSnapshot()
    if (this.#sessionBusy(sessionId, list)) return false
    for (const child of this.#descendants(sessionId, list)) {
      if (this.#sessionBusy(child, list)) return false
    }
    return true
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
    } else if (this.#completions.size > 0) {
      this.#scheduleFlush()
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
    if (!this.#canDeliver(config)) {
      this.#completions.clear()
      return
    }
    const ready: Completion[] = []
    const held = new Map<string, Completion>()
    for (const event of this.#completions.values()) {
      if (!this.#currentCompletion(event, config)) continue
      if (this.#settled(event.sessionId)) ready.push(event)
      else held.set(event.sessionId, event)
    }
    this.#completions.clear()
    for (const [id, event] of held) this.#completions.set(id, event)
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

    const candidate = due[0] ?? ready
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
    const list = this.#deps.sessions.list.getSnapshot()
    let count = 0
    for (const [sessionId, facts] of this.#previous) {
      if (facts.unread && (facts.failed ? config.events.failed : config.events.completed)) {
        // A subagent is part of its parent conversation, and a conversation
        // that is still running or will continue on its own does not need you.
        if (list.byId[sessionId]?.origin !== 'subagent' && this.#settled(sessionId)) count += 1
      } else if (facts.pendingKey !== undefined
        && this.enabledFor(config, { kind: eventKindOfInteraction(facts.pendingKind), sessionId })) count += 1
    }
    const active = config.enabled && config.titleFlash && count > 0
      && (config.condition === 'always' || !this.#deps.env.viewVisible())
    if (this.#attention !== undefined && this.#attention[0] === active && this.#attention[1] === count) return
    this.#attention = [active, count]
    this.#deps.channels.setAttention(active, count)
  }
}
