import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_SUMMARY_PROMPT_EN, DEFAULT_SUMMARY_PROMPT_ZH, SummaryEngine, lastAssistantText, type HostContextLike, type SessionLike } from '../../src/host/summary.ts'
import { apply } from '../../src/index.ts'

interface HarnessOptions {
  config?: unknown
  llm?: unknown
  /** When set, the fake stream ends with a terminal error finish. */
  llmError?: string
}

function harness(options: HarnessOptions = {}) {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
  const provided = new Map<string, unknown>()
  const llmCalls: Array<{ provider: string; model: string; system?: string; source: string }> = []
  const llmText = options.llm instanceof Object && 'text' in options.llm ? String(options.llm.text) : '摘要内容'
  const llm: unknown = options.llm === undefined ? undefined : {
    stream(request: { provider: string; model: string; system?: string; messages: ReadonlyArray<{ content: ReadonlyArray<{ text: string }> }> }) {
      llmCalls.push({ provider: request.provider, model: request.model, system: request.system, source: request.messages[0]!.content[0]!.text })
      return (async function* () {
        yield { type: 'text-delta', text: llmText }
        yield { type: 'finish', reason: options.llmError === undefined ? { kind: 'stop' } : { kind: 'error', failure: { message: options.llmError } } }
      })()
    },
  }
  const ctx: HostContextLike = {
    on: (event, handler) => {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
    get: name => (name === 'llm' ? llm : undefined),
    provide: (name, value) => { provided.set(name, value) },
  }
  let nowMs = 0
  const engine = new SummaryEngine(ctx, { get: () => options.config }, () => nowMs)
  return {
    engine, provided, llmCalls,
    advance(ms: number): void { nowMs += ms },
    fireTurnEnd(session: SessionLike): void {
      for (const handler of handlers.get('session/event') ?? []) handler(session, { type: 'turn/end' })
    },
  }
}

function sessionWithReply(text: string): SessionLike {
  return {
    id: 's1',
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: '帮我改一下' }] },
      { role: 'assistant', content: [{ type: 'text', text }] },
    ],
  }
}

test('lastAssistantText returns the newest assistant text', () => {
  assert.equal(lastAssistantText(sessionWithReply('最终回复')), '最终回复')
  assert.equal(lastAssistantText({ id: 's', deriveMessages: () => [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] }), '')
})

test('llm-summary mode summarizes the settled reply and serves it over the service', async () => {
  const h = harness({ config: { bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' } }, llm: {} })
  h.fireTurnEnd(sessionWithReply('一段很长的最终回复'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.llmCalls.length, 1)
  assert.deepEqual(h.llmCalls[0]!.provider, 'zai')
  assert.deepEqual(h.llmCalls[0]!.model, 'glm-4.7')
  assert.equal(h.llmCalls[0]!.system, DEFAULT_SUMMARY_PROMPT_ZH, 'default language is Chinese')
  assert.notEqual(h.llmCalls[0]!.system, DEFAULT_SUMMARY_PROMPT_EN)
  const entry = await h.engine.getSummary('s1', 0, 0)
  assert.equal(entry.text, '摘要内容')
  assert.equal(entry.generation, 1)
})

test('setLocale switches the built-in prompt language for new summaries', async () => {
  const h = harness({ config: { bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' } }, llm: {} })
  h.engine.setLocale('en')
  h.fireTurnEnd(sessionWithReply('The refactor is done'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.llmCalls[0]!.system, DEFAULT_SUMMARY_PROMPT_EN)
})

test('a custom summary prompt replaces the built-in system prompt', async () => {
  const h = harness({
    config: { bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' }, summaryPrompt: '自定义系统提示' },
    llm: {},
  })
  h.fireTurnEnd(sessionWithReply('最终回复'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.llmCalls[0]!.system, '自定义系统提示')
})

test('apply provides the gateway service under the notifierState key', () => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
  const provided = new Map<string, unknown>()
  const ctx: HostContextLike = {
    on: (event, handler) => {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
    get: () => undefined,
    provide: (name, value) => { provided.set(name, value) },
  }
  apply(ctx)
  assert.ok(provided.has('notifierState'), 'the gateway service must be provided')
  const service = provided.get('notifierState') as {
    getSummary(sessionId: string, minGeneration: number, maxWaitMs: number): Promise<{ text: string; generation: number }>
  }
  return service.getSummary('missing', 0, 0).then(entry => {
    assert.equal(entry.text, '', 'an unknown session yields an empty summary')
    assert.equal(entry.generation, 0)
  })
})

test('other body modes never call the model', async () => {
  const h = harness({ config: { bodyMode: 'reply-preview' }, llm: {} })
  h.fireTurnEnd(sessionWithReply('最终回复'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.llmCalls, [])
  assert.equal((await h.engine.getSummary('s1', 0, 0)).text, '')
})

test('llm-summary without a configured model stays silent', async () => {
  const h = harness({ config: { bodyMode: 'llm-summary' }, llm: {} })
  h.fireTurnEnd(sessionWithReply('最终回复'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.llmCalls, [])
})

test('a missing llm service degrades silently', async () => {
  const h = harness({ config: { bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' } } })
  h.fireTurnEnd(sessionWithReply('最终回复'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await h.engine.getSummary('s1', 0, 0)).text, '')
})

test('a failed stream leaves no summary behind', async () => {
  const h = harness({
    config: { bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' } },
    llm: {},
    llmError: '上游 502',
  })
  h.fireTurnEnd(sessionWithReply('最终回复'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.llmCalls.length, 1, 'the stream was attempted')
  assert.equal((await h.engine.getSummary('s1', 0, 0)).text, '', 'a failed stream must not store a summary')
})

test('a second settled turn bumps the generation and refreshes the summary', async () => {
  const h = harness({ config: { bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' } }, llm: {} })
  h.fireTurnEnd(sessionWithReply('第一轮回复'))
  await new Promise(resolve => setImmediate(resolve))
  h.fireTurnEnd(sessionWithReply('第二轮的最新回复'))
  await new Promise(resolve => setImmediate(resolve))
  const entry = await h.engine.getSummary('s1', 0, 0)
  assert.equal(entry.generation, 2, 'each stored summary bumps the generation')
})

test('getSummary waits for a fresher generation within its wait budget', async () => {
  const h = harness({ config: { bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' } }, llm: {} })
  const peek = await h.engine.getSummary('s1', 0, 0)
  assert.equal(peek.generation, 0)
  const waited = h.engine.getSummary('s1', 1, 8_000)
  h.advance(200)
  h.fireTurnEnd(sessionWithReply('第一轮回复'))
  const entry = await waited
  assert.equal(entry.generation, 1)
  assert.equal(entry.text, '摘要内容')
})

test('a stale wait returns the newest entry with its own generation', async () => {
  // Real clock: the poll deadline must actually elapse (the fake clock never moves).
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
  const ctx: HostContextLike = {
    on: (event, handler) => {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
    get: name => (name === 'llm' ? {
      stream() {
        return (async function* () {
          yield { type: 'text-delta', text: '摘要内容' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    } : undefined),
    provide: () => {},
  }
  const engine = new SummaryEngine(ctx, { get: () => ({ bodyMode: 'llm-summary', summaryModel: { provider: 'zai', model: 'glm-4.7' } }) })
  engine // install the session/event handler
  for (const handler of handlers.get('session/event') ?? []) handler(sessionWithReply('第一轮回复'), { type: 'turn/end' })
  await new Promise(resolve => setImmediate(resolve))
  const stale = await engine.getSummary('s1', 5, 120)
  assert.equal(stale.generation, 1)
  assert.equal(stale.text, '摘要内容')
})
