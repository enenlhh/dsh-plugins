import assert from 'node:assert/strict'
import test from 'node:test'

import { diffFacts, eventKindOfInteraction, factsOf, PRIORITY } from '../../src/client/diff.ts'
import type { SessionStatusLike, SessionStatusSnapshotLike } from '../../src/client/types.ts'

function status(overrides: Partial<SessionStatusLike>): SessionStatusLike {
  return {
    running: false,
    pendingInteraction: undefined,
    completionUnread: false,
    completionFailed: false,
    ...overrides,
  }
}

function snapshot(rows: Record<string, Partial<SessionStatusLike>>): SessionStatusSnapshotLike {
  return new Map(Object.entries(rows).map(([id, value]) => [id, status(value)]))
}

const APPROVAL = { key: 'k1', kind: 'approval', sessionId: 's1' }

test('baseline reports only pending interactions, never unread completions', () => {
  const next = factsOf(snapshot({
    s1: { pendingInteraction: APPROVAL },
    s2: { completionUnread: true, completionFailed: false },
  }))
  const events = diffFacts(new Map(), next, { baseline: true })
  assert.deepEqual(events, [{ kind: 'approval', sessionId: 's1' }])
})

test('a rising unread edge reports completed; a failing completion reports failed', () => {
  const before = factsOf(snapshot({ s1: {} }))
  const next = factsOf(snapshot({ s1: { completionUnread: true } }))
  assert.deepEqual(diffFacts(before, next, { baseline: false }), [{ kind: 'completed', sessionId: 's1' }])

  const failedNext = factsOf(snapshot({ s1: { completionUnread: true, completionFailed: true } }))
  const fromClean = factsOf(snapshot({ s1: {} }))
  assert.deepEqual(diffFacts(fromClean, failedNext, { baseline: false }), [{ kind: 'failed', sessionId: 's1' }])
})

test('a second failing turn reports failed even while the first unread stands', () => {
  const before = factsOf(snapshot({ s1: { completionUnread: true, completionFailed: false } }))
  const next = factsOf(snapshot({ s1: { completionUnread: true, completionFailed: true } }))
  assert.deepEqual(diffFacts(before, next, { baseline: false }), [{ kind: 'failed', sessionId: 's1' }])
})

test('an unchanged unread row never re-reports on unrelated changes', () => {
  const before = factsOf(snapshot({ s1: { completionUnread: true } }))
  const next = factsOf(snapshot({ s1: { completionUnread: true, running: true } }))
  assert.deepEqual(diffFacts(before, next, { baseline: false }), [])
})

test('a new pending key fires; clearing and changing keys fires again', () => {
  const before = factsOf(snapshot({ s1: { pendingInteraction: APPROVAL } }))
  const replaced = factsOf(snapshot({ s1: { pendingInteraction: { ...APPROVAL, key: 'k2', kind: 'question' } } }))
  assert.deepEqual(diffFacts(before, replaced, { baseline: false }), [{ kind: 'question', sessionId: 's1' }])
})

test('unknown interaction kinds collapse into the generic pending event', () => {
  assert.equal(eventKindOfInteraction('elicitation'), 'pending')
  assert.equal(eventKindOfInteraction(undefined), 'pending')
  assert.equal(eventKindOfInteraction('plan-review'), 'plan-review')
})

test('waiting-for-you events outrank completions', () => {
  for (const waiting of ['approval', 'failed', 'question', 'plan-review', 'pending'] as const) {
    assert.ok(PRIORITY[waiting] > PRIORITY.completed, `${waiting} must outrank completed`)
  }
})
