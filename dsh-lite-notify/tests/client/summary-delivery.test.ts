import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'

import { apply as applyClient } from '../../src/client/index.tsx'
import { DEBOUNCE_MS } from '../../src/client/store.ts'
import type { ClientContextLike, SessionStatusLike } from '../../src/client/types.ts'
import { apply as applyHost } from '../../src/index.ts'
import type { LlmRuntimeLike } from '../../src/host/summary.ts'
import { TYPERT, type NotifierStateService } from '../../src/host/typert.ts'

/** Actual client and host, with an in-memory RPC bridge and no OS or network access. */
function connect(t: TestContext, options: { permission?: string; hold?: boolean; wrongTurn?: boolean } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const notifications: string[] = []
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Notification')
  Object.defineProperty(globalThis, 'Notification', { configurable: true, value: class {
    static permission = options.permission ?? 'granted'
    constructor(_title: string, init: { body: string }) { notifications.push(init.body) }
  } })
  let config = { enabled: true, sound: false, titleFlash: false, bodyMode: 'llm-summary',
    summaryModel: { provider: 'fake', model: 'fake' } }
  const sources: string[] = []
  const requests: number[] = []
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const cleanup: Array<() => void> = []
  const listeners = new Set<() => void>()
  const settings = new Set<() => void>()
  const subscribe = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) }
  const release: Array<() => void> = []
  const llm: LlmRuntimeLike = { async *stream(request) {
    const source = request.messages[0]!.content[0]!.text
    sources.push(source)
    if (options.hold) await new Promise<void>(resolve => release.push(resolve))
    yield { type: 'text-delta', text: 'summary ' + source }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } }
  let host!: NotifierStateService
  applyHost({
    get: name => name === 'llm' ? llm : undefined,
    provide: (_, value) => { host = value as NotifierStateService },
    on: (name, fn) => { handlers.set(name, fn); return () => handlers.delete(name) },
    effect: fn => { cleanup.push(fn()) },
  }, { get: () => config })

  const remote = {
    setLocale: async (locale: string) => ({ ok: true, value: await host.setLocale(locale) }),
    async getSummary(id: string, turn: number, wait: number) {
      requests.push(turn)
      const result = await host.getSummary(id, turn, wait)
      const codec = TYPERT.invocations.find(entry => entry.method === 'getSummary')!.result
      return { ok: true, value: codec.encode(options.wrongTurn ? { ...result, turn: turn + 1 } : result) }
    },
  }
  let status = new Map<string, SessionStatusLike>()
  let completedTurn = 0
  let outlineTurn = 0
  const noop = () => {}
  const ctx: ClientContextLike = {
    effect: fn => { const dispose = fn(); if (dispose) cleanup.push(dispose) },
    on: () => noop, inject: noop,
    get: name => name === 'remote:notifierState' ? remote : undefined,
    locale: { register: () => noop, bind: () => key => key, getSnapshot: () => ({ active: 'zh', revision: 1 }), subscribe: () => noop },
    remote: { $mount: async () => noop },
    slots: { inject: () => noop, register: () => noop },
    configForms: { get: () => ({
      getSnapshot: () => ({ status: 'ready', writable: true, revision: 1, value: config }),
      subscribe: fn => { settings.add(fn); return () => settings.delete(fn) }, mutate: async () => false,
    }) },
    uiSession: { sessionStatus: { getSnapshot: () => status, subscribe, reading: { state: {
      getSnapshot: () => ({ items: { s: { completedTurn } } }), subscribe,
    } } } },
    sessions: { list: {
      getSnapshot: () => ({ byId: { s: { id: 's', displayTitle: 'session' } },
        projectionsBySession: { s: { values: { turnOutline: [{ turn: outlineTurn, response: 'preview ' + outlineTurn }] } } } }),
      subscribe: () => noop,
    } },
  }
  applyClient(ctx)
  const dispose = () => { for (const fn of cleanup.splice(0).reverse()) fn() }
  t.after(() => {
    dispose()
    if (original) Object.defineProperty(globalThis, 'Notification', original)
    else Reflect.deleteProperty(globalThis, 'Notification')
  })
  function publish(unread: boolean) {
    status = new Map([['s', { running: false, completionUnread: unread, completionFailed: false, pendingInteraction: undefined }]])
    listeners.forEach(fn => fn())
  }
  return {
    requests, notifications, sources, dispose,
    finish(turn: number, preview = turn) {
      const emit = (type: string, data: unknown) => handlers.get('session/event')!({ id: 's' }, { type, data })
      emit('turn/start', { turn })
      emit('assistant/message', { turn, message: { content: [{ type: 'text', text: String(turn) }] } })
      emit('turn/end', { turn, reason: { kind: 'completed' } })
      completedTurn = turn
      outlineTurn = preview
      publish(true)
    },
    read() { publish(false) },
    mute() {
      config = { ...config, enabled: false }
      settings.forEach(fn => fn())
      handlers.get('loader/volatile-update')!()
    },
    release() { release.splice(0).forEach(fn => fn()) },
  }
}

test('a fast summary is dispatched once, without waiting for another turn', async t => {
  const h = connect(t)
  h.finish(12)
  assert.deepEqual(h.sources, [])
  t.mock.timers.tick(DEBOUNCE_MS)
  await setImmediate()
  assert.deepEqual(h.requests, [12])
  assert.deepEqual(h.notifications, ['summary 12'])
})

test('only the newest summary is delivered when turns overlap, even with a delayed outline', async t => {
  const h = connect(t, { hold: true })
  h.finish(1)
  t.mock.timers.tick(DEBOUNCE_MS)
  await setImmediate()
  h.finish(2, 1)
  t.mock.timers.tick(DEBOUNCE_MS)
  h.release()
  await setImmediate()
  assert.deepEqual(h.requests, [1, 2])
  assert.deepEqual(h.notifications, ['summary 2'])
})

for (const action of ['read', 'mute', 'dispose'] as const) {
  test('a delayed summary stays silent after ' + action, async t => {
    const h = connect(t, { hold: true })
    h.finish(11)
    t.mock.timers.tick(DEBOUNCE_MS)
    await setImmediate()
    h[action]()
    h.release()
    await setImmediate()
    assert.deepEqual(h.notifications, [])
  })
}

test('without notification permission there is no model request', async t => {
  const h = connect(t, { permission: 'denied' })
  h.finish(42)
  t.mock.timers.tick(DEBOUNCE_MS)
  await setImmediate()
  assert.deepEqual(h.requests, [])
  assert.deepEqual(h.sources, [])
})

test('a completion read before delivery never starts a model request', async t => {
  const h = connect(t)
  h.finish(9)
  h.read()
  t.mock.timers.tick(DEBOUNCE_MS)
  await setImmediate()
  assert.deepEqual(h.requests, [])
  assert.deepEqual(h.sources, [])
  assert.deepEqual(h.notifications, [])
})

test('merging two completions before delivery submits only the selected turn', async t => {
  const h = connect(t)
  h.finish(9)
  h.finish(10)
  t.mock.timers.tick(DEBOUNCE_MS)
  await setImmediate()
  assert.deepEqual(h.requests, [10])
  assert.deepEqual(h.sources, ['10'])
  assert.deepEqual(h.notifications, ['summary 10'])
})

test('a mismatched summary uses only a matching preview, otherwise the name', async t => {
  const h = connect(t, { wrongTurn: true })
  h.finish(3)
  t.mock.timers.tick(DEBOUNCE_MS)
  await setImmediate()
  h.finish(4, 3)
  t.mock.timers.tick(DEBOUNCE_MS)
  await setImmediate()
  assert.deepEqual(h.notifications, ['preview 3', 'session'])
})

test('timeout falls back once and a later result cannot replace it', async t => {
  const h = connect(t, { hold: true })
  h.finish(4)
  t.mock.timers.tick(DEBOUNCE_MS)
  await setImmediate()
  t.mock.timers.tick(6000)
  await setImmediate()
  h.release()
  await setImmediate()
  assert.deepEqual(h.notifications, ['preview 4'])
})
