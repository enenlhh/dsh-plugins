import test from 'node:test'
import assert from 'node:assert/strict'

import { minimax } from '../../src/host/sources/minimax.ts'
import { SourceError } from '../../src/host/sources/types.ts'
import { readUsage } from '../../src/host/read.ts'
import { normalizeConfig } from '../../src/shared/config.ts'
import { resolveProvider } from '../../src/shared/providers.ts'
import { toSourceCatalog } from '../../src/host/catalog.ts'

test('minimax refuses pay-as-you-go sk-api- keys in coding-plan mode without sending HTTP', async () => {
  assert.throws(() => minimax.request({ mode: 'coding-plan', apiKey: 'sk-api-payg' }), (error: unknown) => error instanceof SourceError && error.kind === 'config')
  assert.deepEqual(minimax.fallbackRequests?.({ mode: 'coding-plan', apiKey: 'sk-api-payg' }), [])
  let requests = 0
  await assert.rejects(
    readUsage({ source: minimax, mode: 'coding-plan', apiKey: 'sk-api-payg' }, { fetch: async () => { requests += 1; throw new Error('no') } }),
    (error: unknown) => error instanceof SourceError && error.kind === 'config',
  )
  assert.equal(requests, 0)
})

test('minimax plan request uses documented domestic minimaxi.com and international .io endpoints', () => {
  assert.equal(minimax.request({ mode: 'coding-plan', apiKey: 'sk-cp-1' }).url, 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains')
  assert.equal(minimax.request({ mode: 'coding-plan', apiKey: 'sk-cp-1', baseUrl: 'https://api.minimax.cn/v1' }).url, 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains')
  assert.equal(minimax.request({ mode: 'coding-plan', apiKey: 'sk-cp-1', baseUrl: 'https://api.minimax.io/v1' }).url, 'https://api.minimax.io/v1/api/openplatform/coding_plan/remains')
  assert.deepEqual(minimax.fallbackRequests?.({ mode: 'coding-plan', apiKey: 'sk-cp-1' }).map(r => r.url), ['https://api.minimax.io/v1/api/openplatform/coding_plan/remains'])
  assert.deepEqual(minimax.fallbackRequests?.({ mode: 'coding-plan', apiKey: 'sk-cp-1', pinnedBaseUrl: true }), [])
})

test('minimax plan parse keeps only general model, converts remaining to used, respects weekly status', () => {
  const payload = {
    base_resp: { status_code: 0, status_msg: 'success' },
    model_remains: [
      { model_name: 'video', current_interval_remaining_percent: 10 },
      {
        model_name: 'general',
        current_interval_remaining_percent: 87.5,
        end_time: 1_800_000_000_000,
        current_weekly_status: 1,
        current_weekly_remaining_percent: 60,
        weekly_end_time: 1_800_600_000_000,
      },
    ],
  }
  assert.deepEqual(minimax.parse(payload, 'coding-plan'), {
    balances: [],
    windows: [
      { id: '5h', usedPercent: 12.5, resetsAt: 1_800_000_000_000 },
      { id: '7d', usedPercent: 40, resetsAt: 1_800_600_000_000 },
    ],
  })

  // status=2 exhausted still shows 100% used; status=3 (no weekly cap) omits the weekly window.
  const exhausted = structuredClone(payload)
  exhausted.model_remains[1]!.current_weekly_status = 2
  exhausted.model_remains[1]!.current_weekly_remaining_percent = 0
  assert.deepEqual(minimax.parse(exhausted, 'coding-plan').windows.map(w => [w.id, w.usedPercent]), [['5h', 12.5], ['7d', 100]])
  exhausted.model_remains[1]!.current_weekly_status = 3
  assert.deepEqual(minimax.parse(exhausted, 'coding-plan').windows.map(w => w.id), ['5h'])
})

test('minimax business errors surface numeric code only, never status_msg text', () => {
  assert.throws(
    () => minimax.parse({ base_resp: { status_code: 1004, status_msg: 'invalid token sk-secret-abc' }, model_remains: [] }, 'coding-plan'),
    (error: unknown) => {
      assert.ok(error instanceof SourceError && error.kind === 'http')
      assert.equal(error.message.includes('sk-secret-abc'), false)
      assert.match(error.message, /1004/)
      return true
    },
  )
  assert.throws(() => minimax.parse({ base_resp: { status_code: 0 }, model_remains: [] }, 'coding-plan'), SourceError)
})

test('minimax admin mode never sends the Admin key to non-allowlisted origins and parses available_amount', () => {
  const catalog = toSourceCatalog()
  // Third-party provider endpoint must fall back to an official MiniMax origin.
  const resolved = resolveProvider({
    provider: 'minimax-custom',
    config: normalizeConfig({ providers: { 'minimax-custom': { sourceId: 'minimax', mode: 'admin', adminKeyRef: 'MM_ADMIN', baseUrl: 'https://evil.example/v1', apiKeyRef: 'INFERENCE_KEY' } } }),
    catalog,
  })
  assert.equal(resolved.mode, 'admin')
  assert.equal(resolved.baseUrl, 'https://api.minimax.io')
  assert.equal(resolved.apiKeyRef, 'MM_ADMIN', 'admin ref only, never inference apiKeyRef')
  assert.equal(resolved.baseUrlPinned, true)

  // Official CN origin is preserved for the Admin call.
  const cn = resolveProvider({
    provider: 'minimax-cn',
    config: normalizeConfig({ providers: { 'minimax-cn': { mode: 'admin', adminKeyRef: 'MM_ADMIN' } } }),
    catalog,
    endpointHint: 'https://api.minimax.cn/v1',
  })
  assert.equal(cn.baseUrl, 'https://api.minimax.cn')
  assert.equal(minimax.request({ mode: 'admin', apiKey: 'adm-key', baseUrl: cn.baseUrl }).url, 'https://api.minimax.cn/v1/admin/balance')
  assert.equal(minimax.request({ mode: 'admin', apiKey: 'adm-key', baseUrl: 'https://evil.example' }).url, 'https://api.minimax.io/v1/admin/balance')

  assert.deepEqual(minimax.parse({ available_amount: '-1.25', cash_balance: '2.00', voucher_balance: '0.75' }, 'admin', { mode: 'admin', apiKey: 'k', requestUrl: 'https://api.minimax.cn/v1/admin/balance' }), {
    balances: [{ amount: -1.25, currency: 'CNY', toppedUp: 2, granted: 0.75 }], windows: [],
  })
  assert.throws(() => minimax.parse({ cash_balance: '2' }, 'admin'), SourceError)
})

test('minimax custom non-official origin is queried directly and never mirrored to official hosts', () => {
  assert.equal(minimax.request({ mode: 'coding-plan', apiKey: 'k', baseUrl: 'https://relay.example/v1' }).url, 'https://relay.example/v1/api/openplatform/coding_plan/remains')
  assert.deepEqual(minimax.fallbackRequests?.({ mode: 'coding-plan', apiKey: 'k', baseUrl: 'https://relay.example/v1' }), [])
})
