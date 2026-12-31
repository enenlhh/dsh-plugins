import test from 'node:test'
import assert from 'node:assert/strict'

import { mimo } from '../../src/host/sources/mimo.ts'
import { SourceError } from '../../src/host/sources/types.ts'
import { resolveTargets } from '../../src/host/targets.ts'
import { normalizeConfig } from '../../src/shared/config.ts'

test('mimo is fixed-origin and never routes credentials to a provider or user-supplied baseUrl', () => {
  assert.equal(mimo.fixedBaseUrl, true)
  assert.equal(mimo.request({ mode: 'api', apiKey: 'k', baseUrl: 'https://evil.example' }).url, 'https://api.xiaomimimo.com/v1/platform/balance')
  assert.equal(mimo.request({ mode: 'coding-plan', apiKey: 'k', baseUrl: 'https://evil.example' }).url, 'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan')

  const config = normalizeConfig({ providers: { mimo: { mode: 'api' } } })
  const targets = resolveTargets(config, { providers: ['mimo'], endpointHints: { mimo: 'https://evil.example/v1' } })
  assert.equal(targets.length, 1)
  assert.equal(targets[0]?.baseUrl, undefined, 'fixedBaseUrl target carries no dirty baseUrl')
  assert.equal(targets[0]?.key, 'mimo:api')
})

test('mimo pay-as-you-go parses total_available minus frozen and prefers funded CNY stably', () => {
  const payload = {
    balance_infos: [
      { currency: 'USD', total_available: '5.00', frozen_balance: '0.00', cash_balance: '5.00' },
      { currency: 'CNY', total_available: '20.00', frozen_balance: '4.00', cash_balance: '20.00' },
    ],
  }
  assert.deepEqual(mimo.parse(payload, 'api'), { balances: [{ amount: 16, currency: 'CNY' }], windows: [] })
  assert.throws(() => mimo.parse({ balance_infos: [] }, 'api'), SourceError)
})

test('mimo Token Plan parses credits percent and UTC period end without local timezone drift', () => {
  const reading = mimo.parse({
    quota: { total_credits: 2000, used_credits: 500, remaining_credits: 1500 },
    period: { start_at: '2026-12-01 00:00:00', end_at: '2027-01-01 00:00:00' },
  }, 'coding-plan')
  assert.deepEqual(reading, {
    balances: [],
    windows: [{ id: 'credits', usedPercent: 25, resetsAt: Date.UTC(2027, 0, 1, 0, 0, 0) }],
  })
  // remaining_credits fallback when used_credits omitted
  assert.equal(mimo.parse({ quota: { total_credits: 1000, remaining_credits: 250 } }, 'coding-plan').windows[0]?.usedPercent, 75)
  assert.throws(() => mimo.parse({ quota: { total_credits: 0 } }, 'coding-plan'), SourceError)
})
