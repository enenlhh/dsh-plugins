import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_TIMEOUT_MS, MAX_RESPONSE_BYTES, failureKindForStatus, readUsage, type FetchLike, type HttpResponseLike } from '../../src/host/read.ts'
import { deepseek } from '../../src/host/sources/deepseek.ts'
import { sub2api } from '../../src/host/sources/sub2api.ts'
import { openai } from '../../src/host/sources/openai.ts'
import { SourceError } from '../../src/host/sources/types.ts'

function encodeJson(value: unknown): ArrayBuffer {
  return new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    ...(headers === undefined ? {} : { headers: { get: name => headers[name.toLowerCase()] ?? null } }),
    arrayBuffer: async () => encodeJson(body),
  }
}

interface Call {
  url: string
  headers: Record<string, string>
  signal: AbortSignal | undefined
  redirect: 'error' | undefined
}

function fetchStub(
  respond: (url: string) => { ok: boolean; status: number; body?: unknown; rawText?: string } | Promise<never>,
): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, signal: init.signal, redirect: init.redirect })
    const result = await respond(url)
    return {
      ok: result.ok,
      status: result.status,
      arrayBuffer: async () => (result.rawText !== undefined ? new TextEncoder().encode(result.rawText).buffer : encodeJson(result.body)) as ArrayBuffer,
    }
  }
  return { fetch, calls }
}

const BALANCE_BODY = { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '66.28' }] }

/** A minimal monitor payload for the mirror tests. */
const MONITOR_BODY = {
  success: true,
  data: {
    limits: [
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 42 },
      { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 18 },
    ],
  },
}

test('readUsage performs the request the adapter describes and parses the payload, always with redirect: error', async () => {
  const { fetch, calls } = fetchStub(() => ({ ok: true, status: 200, body: BALANCE_BODY }))

  const reading = await readUsage({ source: deepseek, mode: 'api', apiKey: 'sk-test' }, { fetch })

  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://api.deepseek.com/user/balance')
  assert.equal(calls[0]?.headers.authorization, 'Bearer sk-test')
  assert.equal(calls[0]?.redirect, 'error')
  assert.deepEqual(reading.balances, [{ amount: 66.28, currency: 'CNY' }])
})

test('readUsage applies a default timeout signal, and omits it when the timeout is disabled', async () => {
  const { fetch, calls } = fetchStub(() => ({ ok: true, status: 200, body: BALANCE_BODY }))

  await readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch })
  await readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch, timeoutMs: 0 })

  assert.ok(DEFAULT_TIMEOUT_MS > 0)
  assert.ok(calls[0]?.signal instanceof AbortSignal)
  assert.equal(calls[1]?.signal, undefined)
})

test('readUsage classifies HTTP failures so the UI can explain them', async () => {
  for (const [status, kind] of [
    [401, 'auth'],
    [403, 'auth'],
    [404, 'http'],
    [429, 'http'],
    [500, 'http'],
  ] as const) {
    const { fetch } = fetchStub(() => ({ ok: false, status }))
    await assert.rejects(
      () => readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch }),
      (error: unknown) => error instanceof SourceError && error.kind === kind && error.message === `HTTP ${status}`,
      `expected HTTP ${status} to become a ${kind} failure`,
    )
  }

  assert.equal(failureKindForStatus(200), 'http')
})

test('readUsage reports a transport failure as a network problem', async () => {
  const fetch: FetchLike = async () => {
    throw new TypeError('fetch failed')
  }

  await assert.rejects(
    () => readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch }),
    (error: unknown) => error instanceof SourceError && error.kind === 'network' && error.message === 'fetch failed',
  )
})

test('readUsage reports an aborted request as a network problem', async () => {
  const fetch: FetchLike = async () => {
    const abort = new Error('The operation was aborted due to timeout')
    abort.name = 'TimeoutError'
    throw abort
  }

  await assert.rejects(
    () => readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch }),
    (error: unknown) => error instanceof SourceError && error.kind === 'network',
  )
})

test('readUsage reports a non-JSON body with a fixed message and never echoes V8 parse snippets', async () => {
  const fakeKey = 'sk-super-secret-billing-key-9999'
  const { fetch } = fetchStub(() => ({ ok: true, status: 200, rawText: `"${fakeKey.slice(0, 12)}" not json ${fakeKey}` }))

  await assert.rejects(
    () => readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch }),
    (error: unknown) => {
      assert.ok(error instanceof SourceError)
      assert.equal(error.kind, 'parse')
      assert.equal(error.message, 'Invalid JSON response')
      assert.equal(error.message.includes(fakeKey.slice(0, 8)), false)
      return true
    },
  )
})

test('readUsage rejects oversized bodies by Content-Length before reading and by actual byte length after reading', async () => {
  let arrayBufferCalls = 0
  const byHeader: FetchLike = async () => ({
    ok: true,
    status: 200,
    headers: { get: name => (name === 'content-length' ? String(MAX_RESPONSE_BYTES + 1) : null) },
    arrayBuffer: async () => { arrayBufferCalls += 1; return new ArrayBuffer(0) },
  })
  await assert.rejects(
    () => readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch: byHeader }),
    (error: unknown) => error instanceof SourceError && error.kind === 'parse' && error.message === 'Response body too large',
  )
  assert.equal(arrayBufferCalls, 0)

  const oversized = new ArrayBuffer(MAX_RESPONSE_BYTES + 1)
  const bySize: FetchLike = async () => ({ ok: true, status: 200, arrayBuffer: async () => oversized })
  await assert.rejects(
    () => readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch: bySize }),
    (error: unknown) => error instanceof SourceError && error.kind === 'parse' && error.message === 'Response body too large',
  )
})

test('readUsage cancels oversized streams on the first excess byte, including absent or understated lengths', async () => {
  for (const length of [undefined, '128', String(MAX_RESPONSE_BYTES + 1)]) {
    let pulls = 0
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++
        if (pulls === 1) controller.enqueue(new Uint8Array(MAX_RESPONSE_BYTES))
        else if (pulls === 2) controller.enqueue(new Uint8Array(1))
        else controller.close()
      },
      cancel() { cancelled = true },
    }, { highWaterMark: 0 })
    const response = new Response(body, { headers: length === undefined ? {} : { 'content-length': length } })
    await assert.rejects(readUsage({ source: deepseek, mode: 'api', apiKey: 'mock' }, { fetch: async () => response }),
      (error: unknown) => error instanceof SourceError && error.kind === 'parse' && error.message === 'Response body too large')
    assert.equal(pulls, Number(length) > MAX_RESPONSE_BYTES ? 0 : 2)
    assert.equal(cancelled, true)
    assert.equal(body.locked, false)
  }
})

test('cancellation interrupts a pending body read and releases its stream lock', async () => {
  const owner = new AbortController()
  let cancelled = false
  let ready!: () => void
  const started = new Promise<void>(resolve => { ready = resolve })
  const body = new ReadableStream<Uint8Array>({
    pull() { ready() },
    cancel() { cancelled = true },
  }, { highWaterMark: 0 })
  const reading = readUsage({ source: deepseek, mode: 'api', apiKey: 'mock' }, {
    fetch: async () => new Response(body), signal: owner.signal,
  })
  await started
  owner.abort()
  await assert.rejects(reading, (error: unknown) => error instanceof SourceError && error.kind === 'network')
  assert.equal(cancelled, true)
  assert.equal(body.locked, false)
})

test('a stream exactly at the limit can split a UTF-8 character between chunks', async () => {
  const payload = new Uint8Array(MAX_RESPONSE_BYTES).fill(32)
  payload.set(new TextEncoder().encode(JSON.stringify({ tag: '汉', ...BALANCE_BODY })))
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(payload.subarray(0, 9))
    controller.enqueue(payload.subarray(9))
    controller.close()
  } })
  const reading = await readUsage({ source: deepseek, mode: 'api', apiKey: 'mock' }, { fetch: async () => new Response(stream) })
  assert.equal(reading.balances[0]?.amount, 66.28)
})

test('readUsage reports interrupted body reads as network failures after the headers succeed', async () => {
  for (const bodyError of [
    new DOMException('The operation was aborted', 'AbortError'),
    new DOMException('The operation timed out', 'TimeoutError'),
    new TypeError('terminated'),
  ]) {
    const fetch: FetchLike = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => {
        throw bodyError
      },
    })

    await assert.rejects(
      () => readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch }),
      (error: unknown) => error instanceof SourceError && error.kind === 'network' && error.message === bodyError.message,
      `expected a body ${bodyError.name} to become a network failure`,
    )
  }
})

test('readUsage lets the adapter reject a payload it cannot read', async () => {
  const { fetch } = fetchStub(() => ({ ok: true, status: 200, body: { unexpected: true } }))

  await assert.rejects(
    () => readUsage({ source: deepseek, mode: 'api', apiKey: 'k' }, { fetch }),
    (error: unknown) => error instanceof SourceError && error.kind === 'parse',
  )
})

test('readUsage surfaces a configuration problem without touching the network', async () => {
  const { fetch, calls } = fetchStub(() => ({ ok: true, status: 200, body: {} }))

  await assert.rejects(
    () => readUsage({ source: sub2api, mode: 'api', apiKey: 'sk-abc' }, { fetch }),
    (error: unknown) => error instanceof SourceError && error.kind === 'config',
  )
  assert.equal(calls.length, 0)
})

test('readUsage falls through to a mirror endpoint when the primary rejects the key', async () => {
  const { zai } = await import('../../src/host/sources/zai.ts')
  const urls: string[] = []
  const fetch: FetchLike = async url => {
    urls.push(url)
    // The China host answers a global key with an authentication envelope.
    if (url.includes('open.bigmodel.cn')) {
      return jsonResponse({ code: 1000, msg: '身份验证失败。', success: false })
    }
    return jsonResponse(MONITOR_BODY)
  }

  const reading = await readUsage({ source: zai, mode: 'coding-plan', apiKey: 'k' }, { fetch })

  assert.deepEqual(urls, [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://api.z.ai/api/monitor/usage/quota/limit',
  ])
  assert.deepEqual(reading.windows.map(window => window.id), ['5h', '7d'])
})

test('readUsage reports an answered failure over an unreachable one', async () => {
  const { zai } = await import('../../src/host/sources/zai.ts')
  let call = 0
  const fetch: FetchLike = async () => {
    call += 1
    if (call === 1) throw new TypeError('fetch failed')
    return jsonResponse({ code: 1000, msg: 'Authentication Failed', success: false })
  }

  await assert.rejects(
    () => readUsage({ source: zai, mode: 'coding-plan', apiKey: 'k' }, { fetch }),
    (error: unknown) => error instanceof SourceError && error.kind === 'auth' && error.message === 'Authentication Failed',
  )
})

test('readUsage does not fall through when the user pinned the endpoint', async () => {
  const { zai } = await import('../../src/host/sources/zai.ts')
  const urls: string[] = []
  const fetch: FetchLike = async url => {
    urls.push(url)
    return jsonResponse({ code: 1000, msg: 'Authentication Failed', success: false })
  }

  await assert.rejects(() =>
    readUsage(
      { source: zai, mode: 'coding-plan', apiKey: 'k', baseUrl: 'https://api.z.ai', pinnedBaseUrl: true },
      { fetch },
    ),
  )
  assert.deepEqual(urls, ['https://api.z.ai/api/monitor/usage/quota/limit'])
})

test('a provider-declared endpoint is used first, with the mirror still available', async () => {
  const { zai } = await import('../../src/host/sources/zai.ts')
  const urls: string[] = []
  const fetch: FetchLike = async url => {
    urls.push(url)
    return jsonResponse({ code: 1000, msg: 'Authentication Failed', success: false })
  }

  await assert.rejects(() =>
    readUsage({ source: zai, mode: 'coding-plan', apiKey: 'k', baseUrl: 'https://api.z.ai' }, { fetch }),
  )
  assert.deepEqual(urls, [
    'https://api.z.ai/api/monitor/usage/quota/limit',
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
  ])
})

const COST_MONTH = Date.UTC(2026, 10, 1)
const COST_NOW = Date.UTC(2026, 10, 6, 12, 34, 56)
const costBucket = (day: number, value: unknown) => ({
  object: 'bucket', start_time: COST_MONTH / 1000 + day * 86_400, end_time: COST_MONTH / 1000 + (day + 1) * 86_400,
  results: [{ object: 'organization.costs.result', amount: { value, currency: 'usd' } }],
})
const costPage = (data: unknown[] = [], next: string | null = null) => ({ object: 'page', data, has_more: next !== null, next_page: next })
const adminInput = { source: openai, mode: 'admin' as const, apiKey: 'fake-admin-secret' }

test('OpenAI read captures the reporting clock once across all fixed-origin, nonredirecting pages', async () => {
  let reads = 0
  const calls: Parameters<FetchLike>[] = []
  const pages = [costPage([costBucket(0, 1.25)], 'opaque+/cursor'), costPage([costBucket(5, -0.001)])]
  const fetch: FetchLike = async (url, init) => {
    calls.push([url, init])
    return jsonResponse(pages[calls.length - 1])
  }
  const reading = await readUsage({ ...adminInput, baseUrl: 'https://private-relay.invalid/path', pinnedBaseUrl: true }, {
    fetch, now: () => { reads += 1; return reads === 1 ? COST_NOW : Date.UTC(2026, 11, 1) },
  })
  assert.equal(reads, 1)
  assert.equal(reading.currentMonthSpend?.amount, 1.249)
  assert.equal(calls.length, 2)
  for (const [urlText, init] of calls) {
    const url = new URL(urlText)
    assert.equal(url.origin, 'https://api.openai.com')
    assert.equal(url.pathname, '/v1/organization/costs')
    assert.equal(url.searchParams.get('start_time'), String(COST_MONTH / 1000))
    assert.equal(url.searchParams.has('end_time'), false)
    assert.equal(url.searchParams.has('group_by'), false)
    assert.equal(url.searchParams.has('project_ids'), false)
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.authorization, 'Bearer fake-admin-secret')
  }
})

test('OpenAI applies one overall deadline instead of resetting the timeout for every page', async t => {
  let clock = 10_000
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  const fetch: FetchLike = async () => {
    calls += 1
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => {
        clock += 600
        return encodeJson(costPage([costBucket(calls - 1, calls)], 'later'))
      },
    }
  }
  await assert.rejects(() => readUsage(adminInput, { fetch, now: () => COST_NOW, timeoutMs: 1_000 }),
    (error: unknown) => error instanceof SourceError && error.kind === 'network')
  assert.equal(calls, 2)
})

test('OpenAI timeout aborts a later body read and never requests another page', async () => {
  let calls = 0
  let bodyAborted = false
  let guard: ReturnType<typeof setTimeout> | undefined
  const fetch: FetchLike = async (_url, init) => {
    calls += 1
    if (calls === 1) return jsonResponse(costPage([costBucket(0, 1)], 'later'))
    return {
      ok: true,
      status: 200,
      arrayBuffer: () => new Promise<ArrayBuffer>((_resolve, reject) => {
        const aborted = () => { bodyAborted = true; reject(new Error('sensitive body aborted')) }
        if (init.signal?.aborted === true) aborted()
        else init.signal?.addEventListener('abort', aborted, { once: true })
        guard = setTimeout(() => reject(new Error('timeout signal did not abort body')), 1_000)
      }),
    }
  }
  try {
    await assert.rejects(() => readUsage(adminInput, { fetch, now: () => COST_NOW, timeoutMs: 20 }),
      (error: unknown) => error instanceof SourceError && error.kind === 'network')
    assert.equal(bodyAborted, true)
    assert.equal(calls, 2)
  } finally {
    clearTimeout(guard)
  }
})

test('OpenAI owner abort during headers or body read prevents another page or publication, even if fetch ignores abort', async () => {
  for (const duringBody of [true, false]) {
    const controller = new AbortController()
    let calls = 0
    const fetch: FetchLike = async () => {
      calls += 1
      if (!duringBody) controller.abort()
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => {
          if (duringBody) controller.abort()
          return encodeJson(costPage([costBucket(0, 1)], 'later'))
        },
      }
    }
    await assert.rejects(() => readUsage(adminInput, { fetch, now: () => COST_NOW, signal: controller.signal }),
      (error: unknown) => error instanceof SourceError && error.kind === 'network')
    assert.equal(calls, 1)
  }
})

test('OpenAI owner cancellation while awaiting the final body rejects a late success after an earlier valid page', async () => {
  const controller = new AbortController()
  let release: (payload: ArrayBuffer) => void = () => { throw new Error('body has not started') }
  let started: () => void = () => {}
  const bodyStarted = new Promise<void>(resolve => { started = resolve })
  let calls = 0
  let bodySignal: AbortSignal | undefined
  const fetch: FetchLike = async (_url, init) => {
    calls += 1
    if (calls === 1) return jsonResponse(costPage([costBucket(0, 12)], 'last'))
    bodySignal = init.signal
    return { ok: true, status: 200, arrayBuffer: () => new Promise<ArrayBuffer>(resolve => { release = resolve; started() }) }
  }
  const pending = readUsage(adminInput, { fetch, now: () => COST_NOW, timeoutMs: 0, signal: controller.signal })
  await bodyStarted
  controller.abort()
  release(encodeJson(costPage([costBucket(1, 2)])))
  await assert.rejects(pending, (error: unknown) => error instanceof SourceError && error.kind === 'network')
  assert.equal(bodySignal?.aborted, true)
  assert.equal(calls, 2)
})

test('OpenAI first-second month reads and already-aborted owners never start HTTP', async () => {
  const controller = new AbortController()
  controller.abort()
  let calls = 0
  const fetch: FetchLike = async () => { calls += 1; throw new Error('must not fetch') }
  const empty = await readUsage(adminInput, { fetch, now: () => COST_MONTH + 999 })
  assert.equal(empty.currentMonthSpend?.amount, null)
  await assert.rejects(() => readUsage(adminInput, { fetch, now: () => COST_NOW, signal: controller.signal }), SourceError)
  assert.equal(calls, 0)
})

test('OpenAI later-page HTTP, transport, JSON and amount failures remain atomic and sanitized without fallback', async () => {
  const secret = 'fake-admin-secret https://private.invalid/?cursor=secret raw-payload'
  for (const failure of ['401', '403', '429', '302', 'transport', 'json', 'amount'] as const) {
    let calls = 0
    const fetch: FetchLike = async () => {
      calls += 1
      if (calls === 1) return jsonResponse(costPage([costBucket(0, 12)], 'secret-cursor'))
      if (failure === 'transport') throw new Error(secret)
      if (failure === 'json') return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(`"${secret}" trailing`).buffer }
      if (failure === 'amount') return jsonResponse(costPage([costBucket(1, null)]))
      return jsonResponse({ error: secret }, Number(failure))
    }
    const expected = failure === '401' || failure === '403' ? 'auth'
      : failure === 'json' || failure === 'amount' ? 'parse' : failure === 'transport' ? 'network' : 'http'
    await assert.rejects(() => readUsage(adminInput, { fetch, now: () => COST_NOW }),
      (error: unknown) => error instanceof SourceError && error.kind === expected
        && !/fake-admin-secret|private|cursor|raw-payload/.test(error.message))
    assert.equal(calls, 2)
  }
})

test('readUsage merges a source supplement into the primary reading without exposing identity', async () => {
  const { openrouter } = await import('../../src/host/sources/openrouter.ts')
  const { fetch, calls } = fetchStub(url => ({
    ok: true,
    status: 200,
    body: url.endsWith('/api/v1/key')
      ? { data: { creator_user_id: 'private-user', free_model_daily_requests: { used: 14, limit: 1000 } } }
      : { data: { total_credits: 20, total_usage: 15.5 } },
  }))

  const reading = await readUsage({ source: openrouter, mode: 'api', apiKey: 'k' }, { fetch, now: () => Date.UTC(2026, 11, 31, 23, 30) })

  assert.deepEqual(calls.map(call => call.url), ['https://openrouter.ai/api/v1/credits', 'https://openrouter.ai/api/v1/key'])
  assert.deepEqual(reading.balances, [{ amount: 4.5, currency: 'USD' }])
  assert.deepEqual(reading.windows, [{
    id: 'free-day',
    usedPercent: 1.4,
    used: 14,
    limit: 1000,
    resetsAt: Date.UTC(2027, 0, 1),
  }])
  assert.equal(JSON.stringify(reading).includes('private-user'), false)
})

test('readUsage keeps the primary reading when a supplement fails or is unparseable', async () => {
  const { openrouter } = await import('../../src/host/sources/openrouter.ts')
  for (const keyResponse of [
    { ok: false, status: 500 },
    { ok: true, status: 200, body: { data: {} } },
  ]) {
    const { fetch, calls } = fetchStub(url => url.endsWith('/api/v1/key')
      ? keyResponse
      : { ok: true, status: 200, body: { data: { total_credits: 20, total_usage: 15.5 } } })

    const reading = await readUsage({ source: openrouter, mode: 'api', apiKey: 'k' }, { fetch, now: () => 0 })

    assert.equal(calls.length, 2)
    assert.deepEqual(reading.balances, [{ amount: 4.5, currency: 'USD' }])
    assert.deepEqual(reading.windows, [])
  }
})
