/**
 * Pure status-diff rules: turning the `sessionStatus` table into notifier
 * events. No DOM, no platform imports — this module is the tested brain of the
 * notifier:
 *
 * - a pending interaction (approval, question, plan review) is priority 1 and
 *   beats a turn completion (priority 0) in the same burst;
 * - completions notify on a rising unread edge or an advance to a new
 *   completed turn while the reminder remains unread;
 * - on connect (baseline) only already-waiting pending interactions fire, so a
 *   page reload does not replay every unread completion.
 */
import type { SessionStatusSnapshotLike } from './types.ts'

export type NotifierEventKind = 'completed' | 'failed' | 'approval' | 'question' | 'plan-review' | 'pending'

export interface NotifierEvent {
  readonly kind: NotifierEventKind
  readonly sessionId: string
}

export interface SessionFacts {
  readonly completedTurn?: number
  readonly unread: boolean
  readonly failed: boolean
  readonly pendingKey: string | undefined
  readonly pendingKind: string | undefined
}

export const EMPTY_FACTS: SessionFacts = {
  unread: false,
  failed: false,
  pendingKey: undefined,
  pendingKind: undefined,
}

/** Delivery priority: waiting-for-you beats done. Higher wins. */
export const PRIORITY: Readonly<Record<NotifierEventKind, 0 | 1>> = {
  completed: 0,
  approval: 1,
  failed: 1,
  question: 1,
  'plan-review': 1,
  pending: 1,
}

const KIND_BY_INTERACTION: Readonly<Record<string, NotifierEventKind>> = {
  approval: 'approval',
  question: 'question',
  'plan-review': 'plan-review',
}

/** Map a pending interaction's domain kind to a notifier event kind. */
export function eventKindOfInteraction(kind: string | undefined): NotifierEventKind {
  if (kind !== undefined) {
    const mapped = KIND_BY_INTERACTION[kind]
    if (mapped !== undefined) return mapped
  }
  return 'pending'
}

/** Collapse the status table into the facts the diff rules compare. */
export function factsOf(snapshot: SessionStatusSnapshotLike, records?: Readonly<Record<string, { completedTurn: number }>>): Map<string, SessionFacts> {
  const facts = new Map<string, SessionFacts>()
  for (const [sessionId, status] of snapshot) {
    facts.set(sessionId, {
      completedTurn: records?.[sessionId]?.completedTurn,
      unread: status.completionUnread,
      failed: status.completionFailed,
      pendingKey: status.pendingInteraction?.key,
      pendingKind: status.pendingInteraction?.kind,
    })
  }
  return facts
}

/**
 * Compare the previous facts against the next and return the events to queue.
 * With `baseline` the only events are pending interactions that are already
 * waiting when the notifier connects (approval requests survive page reloads).
 */
export function diffFacts(
  previous: ReadonlyMap<string, SessionFacts>,
  next: ReadonlyMap<string, SessionFacts>,
  options: { baseline: boolean },
): NotifierEvent[] {
  const events: NotifierEvent[] = []
  for (const [sessionId, facts] of next) {
    const before = previous.get(sessionId) ?? EMPTY_FACTS

    const pendingAppeared = facts.pendingKey !== undefined &&
      (facts.pendingKey !== before.pendingKey || facts.pendingKind !== before.pendingKind)
    if (pendingAppeared) {
      events.push({ kind: eventKindOfInteraction(facts.pendingKind), sessionId })
    }
    if (options.baseline) continue

    const advanced = facts.completedTurn !== undefined && before.completedTurn !== undefined
      && facts.completedTurn > before.completedTurn
    if (facts.unread && (!before.unread || advanced)) {
      // A failed completion also raises `unread`; report the failure, not a done.
      events.push({ kind: facts.failed ? 'failed' : 'completed', sessionId })
    } else if (facts.failed && !before.failed) {
      // A second failing turn while the first unread reminder is still standing.
      events.push({ kind: 'failed', sessionId })
    }
  }
  return events
}
