import assert from 'node:assert/strict'
import test from 'node:test'

import { DEBOUNCE_MS, WAITING_COOLDOWN_MS, NotifierStore, type NotifierChannels, type NotifierEnv } from '../../src/client/store.ts'
import { notifierSettings } from '../../src/client/settings-scope.ts'
import type { SessionListStateLike, SessionStatusLike, SessionStatusSnapshotLike, SessionSummaryLike } from '../../src/client/types.ts'

function observable<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: (): T => value,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next: T): void {
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

const BASE_STATUS: SessionStatusLike = {
  running: false,
  pendingInteraction: undefined,
  completionUnread: false,
  completionFailed: false,
}

function snapshotOf(rows: Record<string, Partial<SessionStatusLike>>): SessionStatusSnapshotLike {
  return new Map(Object.entries(rows).map(([id, overrides]) => [id, { ...BASE_STATUS, ...overrides }]))
}

const APPROVAL_S1 = { key: 'k1', kind: 'approval', sessionId: 's1' }
const QUESTION_S2 = { key: 'q1', kind: 'question', sessionId: 's2' }

function harness(options: { formValue?: unknown; visible?: boolean } = {}) {
  const status = observable<SessionStatusSnapshotLike>(new Map())
  const list = observable<SessionListStateLike>({
    byId: {
      s1: { id: 's1', displayTitle: '重构登录', cwd: '/Users/honghao/repo-a' },
      s2: { id: 's2', displayTitle: '修复 CI', cwd: '/Users/honghao/repo-b/' },
    } satisfies Record<string, SessionSummaryLike>,
    projectionsBySession: {
      s1: { values: { turnOutline: [{ turn: 1, response: '已把登录逻辑改为统一会话管理。' }] } },
    },
  })
  const settings = notifierSettings({
    getSnapshot: () => ({ status: 'ready' as const, value: options.formValue, revision: 1, writable: true }),
    subscribe: () => () => {},
    mutate: async () => true,
  })
  let visible = options.visible ?? false
  let nowMs = 0
  const timers: Array<{ callback: () => void; ms: number; cancelled: boolean }> = []
  const focusListeners: Array<() => void> = []
  const env: NotifierEnv = {
    now: () => nowMs,
    viewVisible: () => visible,
    schedule: (callback, ms) => {
      const timer = { callback, ms, cancelled: false }
      timers.push(timer)
      return () => { timer.cancelled = true }
    },
    onFocusChange: callback => {
      focusListeners.push(callback)
      return () => {}
    },
  }
  const notified: Array<{ kind: string; sessionId: string; title: string; workspace?: string; waitingOthers?: number; preview?: string; bodyMode?: string }> = []
  const attention: Array<[boolean, number]> = []
  const channels: NotifierChannels = {
    notify: dispatch => { notified.push(dispatch) },
    setAttention: (active, count) => { attention.push([active, count]) },
  }
  const store = new NotifierStore({ status, sessions: { list }, settings, channels, env })
  return {
    store,
    status,
    notified,
    attention,
    timers,
    setVisible(value: boolean): void { visible = value },
    advance(ms: number): void { nowMs += ms },
    fireFocusChange(): void {
      for (const listener of [...focusListeners]) listener()
    },
    fire(rows: Record<string, Partial<SessionStatusLike>>): void { status.set(snapshotOf(rows)) },
    flush(): void {
      const timer = timers.at(-1)
      assert.ok(timer, 'a flush timer must be armed')
      assert.equal(timer.cancelled, false, 'the armed flush timer must be live')
      assert.equal(timer.ms, DEBOUNCE_MS)
      timer.callback()
    },
  }
}

test('a baseline approval fires one approval notification with session text', () => {
  const h = harness()
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.store.start()
  h.flush()
  assert.deepEqual(h.notified, [{ kind: 'approval', sessionId: 's1', title: '重构登录', workspace: 'repo-a', preview: '已把登录逻辑改为统一会话管理。', bodyMode: 'reply-preview' }])
  assert.deepEqual(h.attention.at(-1), [true, 1])
})

test('a focused window suppresses the notification and the flash', () => {
  const h = harness({ visible: true })
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.store.start()
  h.flush()
  assert.deepEqual(h.notified, [])
  assert.deepEqual(h.attention.at(-1), [false, 1])
})

test('condition always notifies even while focused', () => {
  const h = harness({ formValue: { condition: 'always' }, visible: true })
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.store.start()
  h.flush()
  assert.equal(h.notified.length, 1)
  assert.deepEqual(h.attention.at(-1), [true, 1])
})

test('a burst of events delivers one waiting-for-you notification', () => {
  const h = harness()
  h.store.start()
  h.fire({
    s1: { completionUnread: true },
    s2: { pendingInteraction: QUESTION_S2 },
  })
  h.flush()
  assert.equal(h.notified.length, 1)
  assert.equal(h.notified[0]!.kind, 'question')
  assert.equal(h.notified[0]!.sessionId, 's2')
  assert.equal(h.notified[0]!.workspace, 'repo-b')
})

test('a failed completion reports failed, not completed', () => {
  const h = harness()
  h.store.start()
  h.fire({ s1: { completionUnread: true, completionFailed: true } })
  h.flush()
  assert.deepEqual(h.notified, [{ kind: 'failed', sessionId: 's1', title: '重构登录', workspace: 'repo-a', preview: '已把登录逻辑改为统一会话管理。', bodyMode: 'reply-preview' }])
})

test('a disabled waiting event falls through to the enabled completion', () => {
  const h = harness({ formValue: { events: { question: false } } })
  h.store.start()
  h.fire({
    s1: { completionUnread: true },
    s2: { pendingInteraction: QUESTION_S2 },
  })
  h.flush()
  assert.deepEqual(h.notified, [{ kind: 'completed', sessionId: 's1', title: '重构登录', workspace: 'repo-a', preview: '已把登录逻辑改为统一会话管理。', bodyMode: 'reply-preview' }])
})

test('a completion with its switch off stays silent', () => {
  const h = harness({ formValue: { events: { completed: false } } })
  h.store.start()
  h.fire({ s1: { completionUnread: true } })
  h.flush()
  assert.deepEqual(h.notified, [])
})

test('the master switch silences notifications and the flash', () => {
  const h = harness({ formValue: { enabled: false } })
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.store.start()
  h.flush()
  assert.deepEqual(h.notified, [])
  assert.deepEqual(h.attention.at(-1), [false, 1])
})

test('an unread row never re-notifies on unrelated status changes', () => {
  const h = harness()
  h.store.start()
  h.fire({ s1: { completionUnread: true } })
  h.flush()
  const timersAfterFirst = h.timers.length
  h.fire({ s1: { completionUnread: true, running: true } })
  assert.equal(h.timers.length, timersAfterFirst, 'no new burst must be armed')
  assert.equal(h.notified.length, 1)
})

test('dispose unarms the timer and clears the attention flash', () => {
  const h = harness()
  h.store.start()
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.store.dispose()
  assert.equal(h.timers.at(-1)!.cancelled, true)
  assert.deepEqual(h.attention.at(-1), [false, 0])
  assert.deepEqual(h.notified, [])
})

test('the flash counts every session that needs the user', () => {
  const h = harness()
  h.store.start()
  h.fire({
    s1: { completionUnread: true },
    s2: { pendingInteraction: QUESTION_S2 },
  })
  assert.deepEqual(h.attention.at(-1), [true, 2])
})

test('the flash count respects disabled events', () => {
  const h = harness({ formValue: { events: { completed: false } } })
  h.store.start()
  h.fire({ s1: { completionUnread: true } })
  assert.deepEqual(h.attention.at(-1), [false, 0])
  h.fire({
    s1: { completionUnread: true },
    s2: { pendingInteraction: QUESTION_S2 },
  })
  assert.deepEqual(h.attention.at(-1), [true, 1])
})

test('the flash count falls when the session row leaves the table', () => {
  const h = harness()
  h.store.start()
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  assert.deepEqual(h.attention.at(-1), [true, 1])
  h.fire({})
  assert.deepEqual(h.attention.at(-1), [false, 0])
})

test('a waiting event that fired while focused surfaces on the next unfocused moment', () => {
  const h = harness({ visible: true })
  h.store.start()
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.flush()
  assert.deepEqual(h.notified, [], 'focused arrival must not notify at once')
  h.setVisible(false)
  h.fireFocusChange()
  assert.deepEqual(h.notified, [{ kind: 'approval', sessionId: 's1', title: '重构登录', workspace: 'repo-a', preview: '已把登录逻辑改为统一会话管理。', bodyMode: 'reply-preview' }])
})

test('a superseded sticky event is replaced by the newest one for the session', () => {
  const h = harness({ visible: true })
  h.store.start()
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.flush()
  h.fire({ s1: { pendingInteraction: { ...APPROVAL_S1, key: 'k2', kind: 'question' } } })
  h.setVisible(false)
  h.fireFocusChange()
  assert.deepEqual(h.notified, [{ kind: 'question', sessionId: 's1', title: '重构登录', workspace: 'repo-a', preview: '已把登录逻辑改为统一会话管理。', bodyMode: 'reply-preview' }])
})

test('a waiting session stays quiet within its cooldown and reminds after it', () => {
  const h = harness()
  h.store.start()
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.flush()
  assert.equal(h.notified.length, 1)
  h.advance(WAITING_COOLDOWN_MS / 2)
  h.fire({ s1: { pendingInteraction: { ...APPROVAL_S1, key: 'k2' } } })
  h.flush()
  assert.equal(h.notified.length, 1, 'the retry within the cooldown must stay quiet')
  h.advance(WAITING_COOLDOWN_MS)
  h.fire({ s1: { pendingInteraction: { ...APPROVAL_S1, key: 'k3' }, running: true } })
  h.flush()
  assert.equal(h.notified.length, 2, 'the expired cooldown must remind again while still pending')
})

test('answering the pending request resets its cooldown', () => {
  const h = harness()
  h.store.start()
  h.fire({ s1: { pendingInteraction: APPROVAL_S1 } })
  h.flush()
  h.advance(WAITING_COOLDOWN_MS / 2)
  h.fire({})
  h.fire({ s1: { pendingInteraction: { ...APPROVAL_S1, key: 'k2' } } })
  h.flush()
  assert.equal(h.notified.length, 2, 'a fresh request after an answer notifies at once')
})

test('the waiting count lands in the notification body', () => {
  const h = harness()
  h.store.start()
  h.fire({
    s1: { pendingInteraction: APPROVAL_S1 },
    s2: { pendingInteraction: QUESTION_S2 },
  })
  h.flush()
  assert.equal(h.notified.length, 1)
  assert.equal(h.notified[0]!.sessionId, 's1')
  assert.equal(h.notified[0]!.waitingOthers, 1)
})

test('reply-preview mode reads the turnOutline preview into the body', () => {
  const h = harness()
  h.store.start()
  h.fire({ s1: { completionUnread: true } })
  h.flush()
  assert.deepEqual(h.notified, [{
    kind: 'completed',
    sessionId: 's1',
    title: '重构登录',
    workspace: 'repo-a',
    preview: '已把登录逻辑改为统一会话管理。',
    bodyMode: 'reply-preview',
  }])
})

test('llm-summary mode carries the turnOutline preview as its fallback', () => {
  const h = harness({ formValue: { bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' } } })
  h.store.start()
  h.fire({ s1: { completionUnread: true } })
  h.flush()
  assert.equal(h.notified[0]!.preview, '已把登录逻辑改为统一会话管理。')
  assert.equal(h.notified[0]!.bodyMode, 'llm-summary')
})

test('session-name mode carries no preview', () => {
  const h = harness({ formValue: { bodyMode: 'session-name' } })
  h.store.start()
  h.fire({ s1: { completionUnread: true } })
  h.flush()
  assert.equal(h.notified[0]!.preview, undefined)
  assert.equal(h.notified[0]!.bodyMode, 'session-name')
})
