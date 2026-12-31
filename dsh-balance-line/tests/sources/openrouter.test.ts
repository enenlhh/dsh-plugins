import test from 'node:test'
import assert from 'node:assert/strict'

import { openrouter } from '../../src/host/sources/openrouter.ts'
import { SourceError } from '../../src/host/sources/types.ts'

// Shape answered by GET https://openrouter.ai/api/v1/credits on 2026-12-31; figures replaced.
const creditsPayload = { data: { total_credits: 20, total_usage: 15.041008018 } }

test('openrouter is a bearer-only balance source with no plan windows', () => {
  assert.deepEqual([...openrouter.modes], ['api'])
  assert.deepEqual([...openrouter.credentialRefs('api')], ['OPENROUTER_API_KEY'])
  assert.equal(openrouter.defaultBaseUrl('api'), 'https://openrouter.ai')
  assert.equal(openrouter.requiresBaseUrl, undefined)
})

test('openrouter builds an authenticated credits request', () => {
  const request = openrouter.request({ mode: 'api', apiKey: 'sk-or-test' })

  assert.equal(request.url, 'https://openrouter.ai/api/v1/credits')
  assert.equal(request.headers.authorization, 'Bearer sk-or-test')
})

test('openrouter builds the credits path off the origin the host hands adapters', () => {
  // resolveProvider keeps only originOf(endpoint): the DSH route's `https://openrouter.ai/api/v1`
  // arrives as the bare origin, and the first version of this adapter produced
  // `https://openrouter.ai/v1/credits` from it (HTTP 404 in the status line).
  const request = openrouter.request({ mode: 'api', apiKey: 'sk-or-test', baseUrl: 'https://openrouter.ai' })

  assert.equal(request.url, 'https://openrouter.ai/api/v1/credits')
})

test('openrouter folds an explicit endpoint that still carries /api or /api/v1 back to the origin', () => {
  for (const baseUrl of ['https://openrouter.ai/api', 'https://openrouter.ai/api/v1/', 'https://openrouter.ai/api/v1']) {
    assert.equal(
      openrouter.request({ mode: 'api', apiKey: 'sk-or-test', baseUrl }).url,
      'https://openrouter.ai/api/v1/credits',
      `unexpected credits URL for baseUrl ${baseUrl}`,
    )
  }
  // A path-prefixed mirror keeps its prefix and regains the /api/v1 tail.
  assert.equal(
    openrouter.request({ mode: 'api', apiKey: 'sk-or-test', baseUrl: 'https://relay.example.com/openrouter/api/v1' }).url,
    'https://relay.example.com/openrouter/api/v1/credits',
  )
})

test('openrouter parses lifetime credits into one USD remainder', () => {
  const reading = openrouter.parse(creditsPayload, 'api')

  assert.deepEqual(reading.balances, [{ amount: 20 - 15.041008018, currency: 'USD' }])
  assert.deepEqual(reading.windows, [])
})

test('openrouter keeps a negative remainder instead of clamping it to zero', () => {
  const reading = openrouter.parse({ data: { total_credits: 5, total_usage: 6.25 } }, 'api')

  assert.deepEqual(reading.balances, [{ amount: -1.25, currency: 'USD' }])
})

test('openrouter accepts the older limit_remaining and limit-usage spellings', () => {
  assert.deepEqual(
    openrouter.parse({ data: { limit: 20, usage: 15, limit_remaining: 5 } }, 'api').balances,
    [{ amount: 5, currency: 'USD' }],
  )
  assert.deepEqual(
    openrouter.parse({ data: { limit_remaining: '3.5' } }, 'api').balances,
    [{ amount: 3.5, currency: 'USD' }],
  )
  assert.deepEqual(
    openrouter.parse({ data: { limit: 10, usage: 2.5 } }, 'api').balances,
    [{ amount: 7.5, currency: 'USD' }],
  )
})

test('openrouter refuses payloads without a usable remainder instead of inventing zero', () => {
  const invalid: unknown[] = [
    null,
    [],
    {},
    { data: null },
    { data: {} },
    { data: { total_credits: 20 } },
    { data: { total_credits: 'abc', total_usage: 1 } },
    { data: { total_credits: 20, total_usage: Number.NaN } },
    { data: { limit: null, usage: 0, limit_remaining: null } },
  ]
  for (const payload of invalid) {
    assert.throws(
      () => openrouter.parse(payload, 'api'),
      (error: unknown) => error instanceof SourceError && error.kind === 'parse',
      `expected a parse failure for ${JSON.stringify(payload)}`,
    )
  }
})

test('openrouter supplements the credits read with the daily free-request window', () => {
  const input = { mode: 'api' as const, apiKey: 'sk-or-test', now: Date.UTC(2026, 11, 31, 23, 30) }
  const [supplement] = openrouter.supplements?.(input) ?? []
  assert.ok(supplement)
  assert.equal(supplement.request.url, 'https://openrouter.ai/api/v1/key')
  assert.equal(supplement.request.headers.authorization, 'Bearer sk-or-test')

  const payload = {
    data: {
      creator_user_id: 'private-user',
      workspace_id: 'private-workspace',
      free_model_daily_requests: { used: '14', limit: 1000, remaining: 986 },
    },
  }
  const partial = supplement.parse(payload, 'api', input)
  assert.deepEqual(partial.windows, [{
    id: 'free-day',
    usedPercent: 1.4,
    used: 14,
    limit: 1000,
    resetsAt: Date.UTC(2027, 0, 1),
  }])
  assert.equal(JSON.stringify(partial).includes('private-user'), false)
  assert.equal(JSON.stringify(partial).includes('private-workspace'), false)
})

test('openrouter clamps the free-request percentage and rejects unusable payloads', () => {
  const input = { mode: 'api' as const, apiKey: 'k', now: 0 }
  const [supplement] = openrouter.supplements?.(input) ?? []
  assert.ok(supplement)
  const parse = supplement.parse
  assert.equal(parse({ data: { free_model_daily_requests: { used: 1500, limit: 1000 } } }, 'api', input).windows?.[0]?.usedPercent, 100)
  for (const payload of [
    null,
    {},
    { data: {} },
    { data: { free_model_daily_requests: { used: 1 } } },
    { data: { free_model_daily_requests: { used: 1, limit: 0 } } },
    { data: { free_model_daily_requests: { used: -1, limit: 10 } } },
  ]) {
    assert.throws(
      () => parse(payload, 'api', input),
      (error: unknown) => error instanceof SourceError && error.kind === 'parse',
    )
  }
})
