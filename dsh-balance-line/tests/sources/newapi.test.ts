import test from 'node:test'
import assert from 'node:assert/strict'

import { newapi, parseNewApiAccount, parseNewApiStatusPolicy, parseNewApiToken } from '../../src/host/sources/newapi.ts'
import { SourceError } from '../../src/host/sources/types.ts'
import { readUsage, type FetchLike, type HttpResponseLike } from '../../src/host/read.ts'

const ORIGIN = 'https://relay.example'

function jsonResponse(body: unknown, status = 200): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    arrayBuffer: async () => new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)).buffer,
  }
}

test('newapi declares api (inference-key quota) and admin (wallet balance) modes with required endpoint', () => {
  assert.deepEqual([...newapi.modes], ['api', 'admin'])
  assert.equal(newapi.requiresBaseUrl, true)
  assert.equal(newapi.adminEditableBaseUrl, true)
  assert.equal(newapi.adminRequiresUserId, true)
  assert.deepEqual([...newapi.credentialRefs('admin')], [])
  assert.equal(newapi.defaultBaseUrl('api'), undefined)
})

test('newapi refuses missing, non-HTTP, and official OpenAI endpoints', () => {
  for (const baseUrl of [undefined, '', 'not a url', 'file:///tmp/x', 'https://api.openai.com/v1', 'https://api.openai.com']) {
    assert.throws(
      () => newapi.request({ mode: 'api', apiKey: 'sk-x', baseUrl }),
      (error: unknown) => error instanceof SourceError && error.kind === 'config',
    )
  }
})

test('parseNewApiToken computes remaining from hard_limit_usd minus cent-denominated total_usage', () => {
  assert.deepEqual(parseNewApiToken({ hard_limit_usd: 20 }, { total_usage: 550 }), {
    balances: [{ amount: 14.5, currency: 'USD' }], windows: [],
  })
  // An exhausted/negative allowance is reported as-is, never clamped into a fake positive balance.
  assert.deepEqual(parseNewApiToken({ hard_limit_usd: 10 }, { total_usage: 1500 }), {
    balances: [{ amount: -5, currency: 'USD' }], windows: [],
  })
})

test('parseNewApiToken never turns New API unlimited sentinel or missing fields into a fake balance', () => {
  assert.deepEqual(parseNewApiToken({ hard_limit_usd: 100_000_000 }, { total_usage: 1234 }), {
    balances: [], windows: [], tokenUsage: { amount: 12.34, currency: 'USD' },
  })
  for (const [sub, use] of [[{}, { total_usage: 100 }], [{ hard_limit_usd: 20 }, {}], [{ hard_limit_usd: 'NaN' }, { total_usage: 0 }]]) {
    assert.throws(() => parseNewApiToken(sub, use), (error: unknown) => error instanceof SourceError && error.kind === 'parse')
  }
  assert.throws(() => parseNewApiToken({ success: false, message: 'bad secret detail' }, { total_usage: 0 }), (error: unknown) => {
    assert.ok(error instanceof SourceError && error.kind === 'http')
    assert.equal(error.message.includes('bad secret detail'), false)
    return true
  })
})

test('parseNewApiAccount scales by site quota_per_unit and CNY exchange rate', () => {
  // Default 500000 quota per USD.
  assert.deepEqual(parseNewApiAccount({ success: true, data: { quota: 5_000_000 } }), {
    balances: [{ amount: 10, currency: 'USD' }], windows: [],
  })
  const cny = parseNewApiStatusPolicy({ success: true, data: { quota_per_unit: 500000, quota_display_type: 'CNY', usd_exchange_rate: 7 } })
  assert.deepEqual(parseNewApiAccount({ data: { quota: 1_000_000 } }, cny), {
    balances: [{ amount: 14, currency: 'CNY' }], windows: [],
  })
  const customUnit = parseNewApiStatusPolicy({ data: { quota_per_unit: 1_000_000 } })
  assert.deepEqual(parseNewApiAccount({ data: { quota: 2_500_000 } }, customUnit), {
    balances: [{ amount: 2.5, currency: 'USD' }], windows: [],
  })
  assert.throws(() => parseNewApiAccount({ data: {} }), (error: unknown) => error instanceof SourceError && error.kind === 'parse')
})

test('readUsage newapi api mode reads subscription and usage with redirect:error and Bearer key', async () => {
  const calls: Array<{ url: string; headers: Record<string, string>; redirect?: string }> = []
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, redirect: init.redirect })
    if (url.endsWith('/subscription')) return jsonResponse({ hard_limit_usd: 50 })
    if (url.endsWith('/usage')) return jsonResponse({ total_usage: 1250 })
    throw new Error('unexpected url ' + url)
  }
  const reading = await readUsage(
    { source: newapi, mode: 'api', apiKey: 'sk-inference', baseUrl: `${ORIGIN}/v1` },
    { fetch },
  )
  assert.deepEqual(calls.map(call => call.url), [`${ORIGIN}/dashboard/billing/subscription`, `${ORIGIN}/dashboard/billing/usage`])
  assert.ok(calls.every(call => call.headers.authorization === 'Bearer sk-inference' && call.redirect === 'error'))
  assert.deepEqual(reading.balances, [{ amount: 37.5, currency: 'USD' }])
})

test('readUsage newapi api mode retries /v1 billing mount on 404 but never on 401 or missing usage', async () => {
  const urls: string[] = []
  const ok404Fetch: FetchLike = async url => {
    urls.push(url)
    if (url === `${ORIGIN}/dashboard/billing/subscription`) return jsonResponse({}, 404)
    if (url.endsWith('/subscription')) return jsonResponse({ hard_limit_usd: 30 })
    return jsonResponse({ total_usage: 1000 })
  }
  const reading = await readUsage({ source: newapi, mode: 'api', apiKey: 'sk-key', baseUrl: ORIGIN }, { fetch: ok404Fetch })
  assert.deepEqual(urls, [
    `${ORIGIN}/dashboard/billing/subscription`,
    `${ORIGIN}/v1/dashboard/billing/subscription`,
    `${ORIGIN}/v1/dashboard/billing/usage`,
  ])
  assert.deepEqual(reading.balances, [{ amount: 20, currency: 'USD' }])

  // 401 must fail as auth immediately without trying alternate mounts.
  const authUrls: string[] = []
  await assert.rejects(
    readUsage({ source: newapi, mode: 'api', apiKey: 'sk-bad', baseUrl: ORIGIN }, {
      fetch: async url => { authUrls.push(url); return jsonResponse({ error: 'bad key sk-bad' }, 401) },
    }),
    (error: unknown) => error instanceof SourceError && error.kind === 'auth' && !error.message.includes('sk-bad'),
  )
  assert.deepEqual(authUrls, [`${ORIGIN}/dashboard/billing/subscription`])

  // Subscription succeeding while usage fails must NOT publish hard_limit_usd as a balance.
  let calls = 0
  await assert.rejects(
    readUsage({ source: newapi, mode: 'api', apiKey: 'sk-key', baseUrl: ORIGIN }, {
      fetch: async url => { calls += 1; return url.endsWith('/subscription') ? jsonResponse({ hard_limit_usd: 99 }) : jsonResponse({}, 500) },
    }),
    (error: unknown) => error instanceof SourceError && error.kind === 'http',
  )
  assert.equal(calls, 2)
})

test('readUsage newapi admin mode calibrates currency via /api/status and reads wallet with New-Api-User', async () => {
  const calls: Array<{ url: string; headers: Record<string, string>; redirect?: string }> = []
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, redirect: init.redirect })
    if (url.endsWith('/api/status')) {
      return jsonResponse({ data: { quota_per_unit: 500000, quota_display_type: 'CNY', usd_exchange_rate: 7.5 } })
    }
    if (url.endsWith('/api/user/self')) return jsonResponse({ success: true, data: { quota: 10_000_000 } })
    throw new Error('unexpected ' + url)
  }
  const reading = await readUsage(
    { source: newapi, mode: 'admin', apiKey: 'site-access-token', baseUrl: ORIGIN, userId: '42' },
    { fetch },
  )
  assert.deepEqual(calls.map(call => call.url), [`${ORIGIN}/api/status`, `${ORIGIN}/api/user/self`])
  assert.equal(calls[0]?.headers.authorization, undefined, '/api/status is public and sends no credential')
  assert.equal(calls[1]?.headers.authorization, 'site-access-token')
  assert.equal(calls[1]?.headers['New-Api-User'], '42')
  assert.ok(calls.every(call => call.redirect === 'error'))
  assert.deepEqual(reading.balances, [{ amount: 150, currency: 'CNY' }]) // 20 USD * 7.5
})

test('readUsage newapi admin mode retries Bearer header on auth rejection', async () => {
  const seen: Array<{ url: string; authorization: string | undefined }> = []
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url, authorization: init.headers.authorization })
    if (url.endsWith('/api/status')) return jsonResponse({ data: { quota_per_unit: 500000, quota_display_type: 'USD' } })
    if (init.headers.authorization === 'tok-1') return jsonResponse({ success: false }, 401)
    return jsonResponse({ data: { quota: 1_000_000 } }) // $2 at default 500000
  }
  const reading = await readUsage(
    { source: newapi, mode: 'admin', apiKey: 'tok-1', baseUrl: ORIGIN, userId: '7' },
    { fetch },
  )
  assert.deepEqual(seen.map(item => [item.url.split(ORIGIN)[1], item.authorization]), [
    ['/api/status', undefined],
    ['/api/user/self', 'tok-1'],
    ['/api/user/self', 'Bearer tok-1'],
  ])
  assert.deepEqual(reading.balances, [{ amount: 2, currency: 'USD' }])
})

test('readUsage newapi admin mode rejects missing or non-digit userId before any HTTP (header injection guard)', async () => {
  for (const userId of [undefined, '', 'abc', '1\r\nX-Inject: 1', '1.5']) {
    let requests = 0
    await assert.rejects(
      readUsage({ source: newapi, mode: 'admin', apiKey: 'tok', baseUrl: ORIGIN, userId }, {
        fetch: async () => { requests += 1; return jsonResponse({}) },
      }),
      (error: unknown) => error instanceof SourceError && error.kind === 'config',
    )
    assert.equal(requests, 0, `no HTTP may be sent for userId ${String(userId)}`)
  }
})

test('readUsage newapi never starts follow-up requests after abort', async () => {
  const controller = new AbortController()
  const urls: string[] = []
  await assert.rejects(
    readUsage(
      { source: newapi, mode: 'admin', apiKey: 'tok', baseUrl: ORIGIN, userId: '1' },
      {
        signal: controller.signal,
        fetch: async url => {
          urls.push(url)
          if (url.endsWith('/api/status')) controller.abort()
          return jsonResponse({ data: { quota: 500000 } })
        },
      },
    ),
    (error: unknown) => error instanceof SourceError,
  )
  assert.deepEqual(urls, [`${ORIGIN}/api/status`], 'abort after /api/status must prevent /api/user/self')
})

test('newapi preserves sub-path deployment prefixes while stripping trailing /v1', async () => {
  const urls: string[] = []
  const fetch: FetchLike = async url => {
    urls.push(url)
    if (url.endsWith('/api/status')) return jsonResponse({ data: { quota_per_unit: 500000 } })
    if (url.endsWith('/api/user/self')) return jsonResponse({ data: { quota: 500000 } })
    return jsonResponse({ hard_limit_usd: 10 })
  }
  await readUsage({ source: newapi, mode: 'admin', apiKey: 'tok', baseUrl: 'https://nas.example/newapi/v1/', userId: '3' }, { fetch })
  assert.deepEqual(urls, ['https://nas.example/newapi/api/status', 'https://nas.example/newapi/api/user/self'])

  const billingUrls: string[] = []
  await readUsage({ source: newapi, mode: 'api', apiKey: 'sk-x', baseUrl: 'https://nas.example/newapi/v1' }, {
    fetch: async url => {
      billingUrls.push(url)
      return jsonResponse(url.endsWith('/subscription') ? { hard_limit_usd: 10 } : { total_usage: 200 })
    },
  })
  assert.deepEqual(billingUrls, ['https://nas.example/newapi/dashboard/billing/subscription', 'https://nas.example/newapi/dashboard/billing/usage'])
})
