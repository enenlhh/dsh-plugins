import test from 'node:test'
import assert from 'node:assert/strict'

import { siliconflow } from '../../src/host/sources/siliconflow.ts'
import { SourceError } from '../../src/host/sources/types.ts'

test('siliconflow builds user info requests on regional origins with mirrors unless pinned', () => {
  assert.equal(siliconflow.request({ mode: 'api', apiKey: 'sk-sf' }).url, 'https://api.siliconflow.cn/v1/user/info')
  assert.equal(siliconflow.request({ mode: 'api', apiKey: 'sk-sf', baseUrl: 'https://api.siliconflow.com/v1' }).url, 'https://api.siliconflow.com/v1/user/info')
  assert.equal(siliconflow.request({ mode: 'api', apiKey: 'sk-sf' }).headers.authorization, 'Bearer sk-sf')
  assert.deepEqual(siliconflow.fallbackRequests?.({ mode: 'api', apiKey: 'sk-sf' }).map(r => r.url), ['https://api.siliconflow.com/v1/user/info'])
  assert.deepEqual(siliconflow.fallbackRequests?.({ mode: 'api', apiKey: 'sk-sf', baseUrl: 'https://api.siliconflow.com/v1' }).map(r => r.url), ['https://api.siliconflow.cn/v1/user/info'])
  assert.deepEqual(siliconflow.fallbackRequests?.({ mode: 'api', apiKey: 'sk-sf', pinnedBaseUrl: true }), [])
})

test('siliconflow parses totalBalance first and infers currency from the responding request origin', () => {
  assert.deepEqual(siliconflow.parse({ data: { totalBalance: 12.5, balance: '10.0' } }, 'api', { mode: 'api', apiKey: 'k', requestUrl: 'https://api.siliconflow.cn/v1/user/info' }), {
    balances: [{ amount: 12.5, currency: 'CNY' }], windows: [],
  })
  assert.deepEqual(siliconflow.parse({ data: { balance: '3.25' } }, 'api', { mode: 'api', apiKey: 'k', requestUrl: 'https://api.siliconflow.com/v1/user/info' }), {
    balances: [{ amount: 3.25, currency: 'USD' }], windows: [],
  })
  assert.throws(() => siliconflow.parse({ data: { status: 'ok' } }, 'api'), (error: unknown) => error instanceof SourceError && error.kind === 'parse')
})

test('siliconflow custom non-official origin is queried directly and never mirrored to official hosts', () => {
  assert.equal(siliconflow.request({ mode: 'api', apiKey: 'k', baseUrl: 'https://relay.example/v1' }).url, 'https://relay.example/v1/user/info')
  assert.deepEqual(siliconflow.fallbackRequests?.({ mode: 'api', apiKey: 'k', baseUrl: 'https://relay.example/v1' }), [])
})
