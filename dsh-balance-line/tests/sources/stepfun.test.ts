import test from 'node:test'
import assert from 'node:assert/strict'

import { stepfun } from '../../src/host/sources/stepfun.ts'
import { SourceError } from '../../src/host/sources/types.ts'

test('stepfun builds /v1/accounts and /step_plan/v1/usage on origin without duplicating path prefixes', () => {
  assert.equal(stepfun.request({ mode: 'api', apiKey: 'sk' }).url, 'https://api.stepfun.com/v1/accounts')
  assert.equal(stepfun.request({ mode: 'coding-plan', apiKey: 'sk', baseUrl: 'https://api.stepfun.com/step_plan/v1' }).url, 'https://api.stepfun.com/step_plan/v1/usage')
  assert.equal(stepfun.request({ mode: 'coding-plan', apiKey: 'sk', baseUrl: 'https://api.stepfun.ai/v1' }).url, 'https://api.stepfun.ai/step_plan/v1/usage')
  assert.deepEqual(stepfun.fallbackRequests?.({ mode: 'api', apiKey: 'sk' }).map(r => r.url), ['https://api.stepfun.ai/v1/accounts'])
  assert.deepEqual(stepfun.fallbackRequests?.({ mode: 'api', apiKey: 'sk', pinnedBaseUrl: true }), [])
})

test('stepfun pay-as-you-go balance and cash/voucher split are parsed with region currency', () => {
  assert.deepEqual(stepfun.parse({ balance: '42.5', total_cash_balance: '40', total_voucher_balance: '2.5' }, 'api', { mode: 'api', apiKey: 'k', requestUrl: 'https://api.stepfun.com/v1/accounts' }), {
    balances: [{ amount: 42.5, currency: 'CNY', toppedUp: 40, granted: 2.5 }], windows: [],
  })
  assert.deepEqual(stepfun.parse({ balance: 5 }, 'api', { mode: 'api', apiKey: 'k', requestUrl: 'https://api.stepfun.ai/v1/accounts' }).balances, [
    { amount: 5, currency: 'USD' },
  ])
  assert.throws(() => stepfun.parse({}, 'api'), SourceError)
})

test('stepfun Step Plan coding family maps five_hour and weekly limited windows as 0..100 percents', () => {
  const reading = stepfun.parse({
    schema_version: 1,
    plan: { family: 'coding', name: 'Step Plan Pro', subscription: { expires_at_ms: 1_800_000_000_000 } },
    quota: {
      windows: [
        { id: 'weekly', limited: true, used_percent: 65.5, resets_at_ms: 1_800_600_000_000 },
        { id: 'five_hour', limited: true, used_percent: 0.5, resets_at_ms: 1_800_018_000_000 },
        { id: 'weekly_extra', limited: false, used_percent: 99 },
      ],
    },
  }, 'coding-plan')
  assert.deepEqual(reading, {
    balances: [],
    windows: [
      { id: '5h', usedPercent: 0.5, resetsAt: 1_800_018_000_000 },
      { id: '7d', usedPercent: 65.5, resetsAt: 1_800_600_000_000 },
    ],
  })
})

test('stepfun Step Plan token family aggregates subscription buckets into a credits window', () => {
  const reading = stepfun.parse({
    schema_version: 1,
    plan: { family: 'token', name: 'Token Plus', subscription: { expires_at_ms: 1_800_000_000_000 } },
    quota: {
      credit_buckets: [
        { type: 'subscription', total: '1000000', remaining: '400000', used_percent: null, resets_at_ms: 1_800_000_000_000 },
        { type: 'topup', total: '500000', remaining: '0', used_percent: 100, expires_at_ms: 1_700_000_000_000 },
      ],
    },
  }, 'coding-plan')
  assert.equal(reading.windows.length, 1)
  assert.equal(reading.windows[0]?.id, 'credits')
  assert.equal(reading.windows[0]?.usedPercent, 60)
  assert.equal(reading.windows[0]?.resetsAt, 1_800_000_000_000)
})

test('stepfun rejects unsupported schema, inactive plan, or empty windows instead of zero', () => {
  assert.throws(() => stepfun.parse({ schema_version: 2 }, 'coding-plan'), SourceError)
  assert.throws(() => stepfun.parse({ schema_version: 1, plan: { family: 'none' }, quota: {} }, 'coding-plan'), SourceError)
  assert.throws(() => stepfun.parse({ schema_version: 1, plan: { family: 'coding' }, quota: { windows: [] } }, 'coding-plan'), SourceError)
})

test('stepfun custom non-official origin is queried directly and never mirrored to official hosts', () => {
  assert.equal(stepfun.request({ mode: 'api', apiKey: 'k', baseUrl: 'https://relay.example/v1' }).url, 'https://relay.example/v1/accounts')
  assert.deepEqual(stepfun.fallbackRequests?.({ mode: 'api', apiKey: 'k', baseUrl: 'https://relay.example/v1' }), [])
  assert.deepEqual(stepfun.fallbackRequests?.({ mode: 'coding-plan', apiKey: 'k', baseUrl: 'https://relay.example' }), [])
})
