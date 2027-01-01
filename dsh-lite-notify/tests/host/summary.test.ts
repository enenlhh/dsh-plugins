import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'

import { DEFAULT_SUMMARY_PROMPT_EN, DEFAULT_SUMMARY_PROMPT_ZH, type HostContextLike, type LlmRuntimeLike } from '../../src/host/summary.ts'
import { TYPERT, type NotifierStateService } from '../../src/host/typert.ts'
import { apply } from '../../src/index.ts'

const model = { provider: 'mock-provider', model: 'mock-model' }
const defaults = { bodyMode: 'llm-summary', summaryModel: model }
type Request = Parameters<LlmRuntimeLike['stream']>[0]

function harness(overrides: Record<string, unknown> = {}, implementation?: LlmRuntimeLike | null) {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const calls: Request[] = []
  let service!: NotifierStateService
  let config = { ...defaults, ...overrides }
  let dispose = () => {}
  const llm: LlmRuntimeLike = {
    stream(request) {
      calls.push(request)
      if (implementation) return implementation.stream(request)
      return (async function* () {
        yield { type: 'text-delta', text: '摘要内容' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const ctx: HostContextLike = {
    on(event, handler) { handlers.set(event, handler); return () => handlers.delete(event) },
    get: name => name === 'llm' && implementation !== null ? llm : undefined,
    provide(name, value) {
      assert.equal(name, 'notifierState')
      service = value as NotifierStateService
    },
    effect(callback) { dispose = callback() },
  }
  apply(ctx, { get: () => config })
  const event = (type: string, data: unknown, id = 's1') => handlers.get('session/event')?.({ id }, { type, data })
  const reply = (turn: number, text: string, id = 's1') => event('assistant/message', {
    turn, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'private' }, { type: 'text', text }] },
  }, id)
  const finish = (turn: number, reason = 'completed', id = 's1') =>
    event('turn/end', { turn, reason: { kind: reason } }, id)
  return {
    service, calls, reply, finish, dispose: () => dispose(),
    configure(change: Record<string, unknown>) {
      config = { ...config, ...change }
      handlers.get('loader/volatile-update')?.()
    },
  }
}

test('the gateway returns an encoded string for setLocale and exact turn for a summary', async () => {
  const h = harness()
  const encode = (name: string, value: unknown) =>
    TYPERT.invocations.find(entry => entry.method === name)!.result.encode(value)
  assert.equal(encode('setLocale', await h.service.setLocale('en')), 'en')
  h.reply(17, 'English input')
  h.finish(17)
  const entry = await h.service.getSummary('s1', 17, 1000)
  assert.deepEqual(encode('getSummary', entry), entry)
  assert.equal(entry.turn, 17)
  assert.equal(h.calls[0]?.system, DEFAULT_SUMMARY_PROMPT_EN)
})

test('the model runs only on demand and sees the last visible text from the requested turn', async () => {
  const h = harness()
  h.reply(7, 'initial text')
  h.reply(7, 'x'.repeat(5000))
  h.finish(7)
  assert.equal(h.calls.length, 0)
  assert.equal((await h.service.getSummary('other', 7, 100)).text, '')
  assert.equal((await h.service.getSummary('s1', 6, 100)).text, '')
  assert.equal(h.calls.length, 0)
  const result = await h.service.getSummary('s1', 7, 1000)
  assert.equal(result.text, '摘要内容')
  assert.deepEqual(await h.service.getSummary('s1', 7, 0), result)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0]?.provider, model.provider)
  assert.equal(h.calls[0]?.model, model.model)
  assert.equal(h.calls[0]?.system, DEFAULT_SUMMARY_PROMPT_ZH)
  assert.equal(h.calls[0]?.messages[0]?.content[0]?.text, 'x'.repeat(4000))
})

test('custom prompt overrides locale', async () => {
  const h = harness({ summaryPrompt: '自定义系统提示' })
  h.reply(1, '本文')
  h.finish(1)
  await h.service.getSummary('s1', 1, 100)
  assert.equal(h.calls[0]?.system, '自定义系统提示')
})

test('master switch, mode, model and the corresponding completion event gate every call', async () => {
  for (const [option, reason] of [
    [{ enabled: false }, 'completed'],
    [{ bodyMode: 'reply-preview' }, 'completed'],
    [{ summaryModel: undefined }, 'completed'],
    [{ events: { completed: false } }, 'completed'],
    [{ events: { failed: false } }, 'error'],
    [{ events: { completed: false, failed: false } }, 'error'],
  ] as const) {
    for (const changeAfterEnd of [false, true]) {
      const h = harness(changeAfterEnd ? {} : option)
      h.reply(3, 'ignored')
      h.finish(3, reason)
      if (changeAfterEnd) h.configure(option)
      assert.equal((await h.service.getSummary('s1', 3, 100)).text, '')
      assert.equal(h.calls.length, 0)
    }
  }
})

test('a configured failure event can use its own text with successful completions disabled', async () => {
  const h = harness({ events: { completed: false, failed: true } })
  h.reply(2, 'failure')
  h.finish(2, 'error')
  assert.equal((await h.service.getSummary('s1', 2, 100)).text, '摘要内容')
})

test('unclaimed reply text expires and cannot be reused after a model switch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = harness()
  h.reply(1, 'source')
  h.finish(1)
  t.mock.timers.tick(60_000)
  assert.equal((await h.service.getSummary('s1', 1, 1000)).text, '')
  h.reply(2, 'source')
  h.finish(2)
  h.configure({ summaryModel: { provider: 'new', model: 'new' } })
  assert.equal((await h.service.getSummary('s1', 2, 100)).text, '')
  assert.equal(h.calls.length, 0)
})

test('a failed turn with no reply never submits text from an earlier turn', async () => {
  const h = harness()
  h.reply(1, 'old')
  h.finish(1)
  h.finish(2, 'error')
  assert.equal((await h.service.getSummary('s1', 2, 100)).text, '')
  assert.equal(h.calls.length, 0)
})

test('missing model service and failed stream return empty text for the exact turn', async () => {
  const broken: LlmRuntimeLike = { async *stream() {
    yield { type: 'text-delta', text: 'partial' }
    yield { type: 'finish', reason: { kind: 'error' } }
  } }
  for (const llm of [null, broken]) {
    const h = harness({}, llm)
    h.reply(1, 'source')
    h.finish(1)
    assert.equal((await h.service.getSummary('s1', 1, 100)).text, '')
  }
})

test('requests for the same turn share work, and a late first result cannot satisfy the next notification', async () => {
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  const h = harness({}, { async *stream(request) {
    const source = request.messages[0]!.content[0]!.text
    if (source === 'A') await blocked
    yield { type: 'text-delta', text: source }
  } })
  h.reply(1, 'A')
  h.finish(1)
  const first = h.service.getSummary('s1', 1, 1000)
  const duplicate = h.service.getSummary('s1', 1, 1000)
  await setImmediate()
  assert.equal(h.calls.length, 1)
  h.reply(2, 'B')
  h.finish(2)
  const second = await h.service.getSummary('s1', 2, 1000)
  assert.equal(second.text, 'B')
  release()
  await Promise.all([first, duplicate])
  assert.deepEqual(await h.service.getSummary('s1', 2, 0), second)
  assert.equal((await h.service.getSummary('s1', 1, 1000)).text, 'A', 'turn 1 lookup returns its own result and never turn 2 text')
  assert.equal(h.calls.length, 2)
})

test('a failed summary never blocks a subsequent request', async () => {
  const h = harness({}, { async *stream(request) {
    if (request.messages[0]!.content[0]!.text === 'A') throw new Error('test failure')
    yield { type: 'text-delta', text: 'B' }
  } })
  h.reply(1, 'A')
  h.finish(1)
  assert.equal((await h.service.getSummary('s1', 1, 100)).text, '')
  h.reply(2, 'B')
  h.finish(2)
  assert.equal((await h.service.getSummary('s1', 2, 100)).text, 'B')
})

test('a hung stream is bounded and aborted on timeout, configuration change or disposal', async () => {
  for (const reason of ['timeout', 'muted', 'disposed']) {
    const h = harness({}, { async *stream() {
      await new Promise<void>(() => {})
      yield { type: 'text-delta', text: 'late' }
    } })
    h.reply(3, 'source')
    h.finish(3)
    const result = h.service.getSummary('s1', 3, reason === 'timeout' ? 10 : 1000)
    await setImmediate()
    if (reason === 'muted') h.configure({ enabled: false })
    if (reason === 'disposed') h.dispose()
    assert.equal((await result).text, '')
    assert.equal(h.calls[0]?.signal?.aborted, true)
    assert.equal((await h.service.getSummary('s1', 3, 0)).text, '')
  }
})

test('back-to-back turns keep each completed turn summary available independently', async () => {
  const h = harness({}, { async *stream(request) {
    yield { type: 'text-delta', text: 'sum:' + request.messages[0]!.content[0]!.text }
  } })
  h.reply(1, 'A')
  h.finish(1)
  // Turn 2 starts and streams before the 800ms-debounced notification requests turn 1's summary.
  h.reply(2, 'B')
  const t1 = await h.service.getSummary('s1', 1, 500)
  assert.equal(t1.text, 'sum:A', 'turn 1 summary survives turn 2 start/messages')
  h.finish(2)
  const t2 = await h.service.getSummary('s1', 2, 500)
  assert.equal(t2.text, 'sum:B')
  assert.equal((await h.service.getSummary('s1', 1, 0)).text, 'sum:A', 'turn 1 cached result is not overwritten by turn 2')
})

test('a timed-out or failed attempt for the same turn is not cached permanently and can retry', async () => {
  let failFirst = true
  const h = harness({}, { async *stream(request) {
    if (failFirst) throw new Error('transient model error')
    yield { type: 'text-delta', text: 'retry-ok:' + request.messages[0]!.content[0]!.text }
  } })
  h.reply(1, 'A')
  h.finish(1)
  const first = await h.service.getSummary('s1', 1, 500)
  assert.equal(first.text, '')
  failFirst = false
  const second = await h.service.getSummary('s1', 1, 500)
  assert.equal(second.text, 'retry-ok:A', 'same turn can retry after a failed attempt')
  assert.equal(h.calls.length, 2, 'second call invokes the model again')
  const third = await h.service.getSummary('s1', 1, 500)
  assert.equal(third.text, 'retry-ok:A')
  assert.equal(h.calls.length, 2, 'successful result is cached')
})
