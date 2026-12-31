import test from 'node:test'
import assert from 'node:assert/strict'

import { createBalanceLine, type BalanceLineDeps, type PluginContextLike } from '../../src/index.ts'
import { normalizeConfig, suggestSourceId } from '../../src/shared/config.ts'
import { resolveProvider } from '../../src/shared/providers.ts'
import { toSourceCatalog } from '../../src/host/catalog.ts'
import { resolveTargets } from '../../src/host/targets.ts'
import { instanceTargetKey } from '../../src/shared/providers.ts'
import { balanceLineViewSchema, credentialReportSchema } from '../../src/host/typert.ts'
import type { FetchLike, HttpResponseLike } from '../../src/host/read.ts'

function jsonResponse(body: unknown, status = 200): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body)).buffer,
  }
}

function makeHost(options: {
  settings: Record<string, unknown>
  piProfiles: Record<string, { baseURL: string; apiKeyEnv?: string }>
  credentials: Record<string, string>
  providers: string[]
  fetchImpl: FetchLike
}) {
  const resolvedRefs: string[] = []
  const describedRefs: string[] = []
  const listeners = new Map<string, Array<() => void>>()
  const ctx: PluginContextLike = {
    get: name => {
      if (name === 'llm') return { listProviders: () => options.providers.map(id => ({ id })) }
      if (name === 'configEditor') {
        return {
          entries: () => [
            { options: { id: 'balance-line' }, fiber: { config: options.settings } },
            { options: { id: 'llm-pi-ai' }, fiber: { config: { providers: options.piProfiles } } },
          ],
        }
      }
      if (name === 'credentials') {
        return {
          resolve: async (ref: string) => {
            resolvedRefs.push(ref)
            const value = options.credentials[ref]
            return value === undefined ? undefined : { value, source: 'store' }
          },
          describe: async (ref: string) => {
            describedRefs.push(ref)
            return { configured: options.credentials[ref] !== undefined, source: 'store', writable: true }
          },
        }
      }
      return undefined
    },
    on: (event, handler) => {
      const list = listeners.get(event) ?? []
      list.push(handler as () => void)
      listeners.set(event, list)
      return () => undefined
    },
    provide: () => undefined,
    effect: callback => { callback() },
    timeout: () => () => undefined,
    interval: () => () => undefined,
  }
  const service = createBalanceLine(ctx, { fetch: options.fetchImpl, credentialFallback: false, config: { get: () => options.settings } })
  return { service, resolvedRefs, describedRefs }
}

test('instanceTargetKey keeps simple keys for official default and separates instances otherwise', () => {
  const catalog = toSourceCatalog()
  const deepseek = catalog.find(c => c.id === 'deepseek')!
  const base = { provider: 'p', sourceId: 'deepseek', mode: 'api' as const }

  assert.equal(instanceTargetKey(deepseek, { ...base }), 'deepseek:api')
  assert.equal(instanceTargetKey(deepseek, { ...base, baseUrl: 'https://api.deepseek.com' }), 'deepseek:api')

  const customA = instanceTargetKey(deepseek, { ...base, baseUrl: 'https://a.example/v1' })
  const customB = instanceTargetKey(deepseek, { ...base, baseUrl: 'https://b.example/v1' })
  assert.notEqual(customA, customB)
  assert.equal(customA, instanceTargetKey(deepseek, { ...base, baseUrl: 'https://a.example/v1/' }), 'trailing slash and /v1 normalize to the same base')
  assert.notEqual(customA, instanceTargetKey(deepseek, { ...base, baseUrl: 'https://a.example/inst2' }), 'different sub-path instances get different keys')

  const refA = instanceTargetKey(deepseek, { ...base, apiKeyRef: 'KEY_A' })
  const refB = instanceTargetKey(deepseek, { ...base, apiKeyRef: 'KEY_B' })
  assert.notEqual(refA, refB)

  // Two providers auto-discovering credentials on the same custom origin never collide.
  const auto1 = instanceTargetKey(deepseek, { ...base, baseUrl: 'https://same.example/v1', provider: 'provider-1' })
  const auto2 = instanceTargetKey(deepseek, { ...base, baseUrl: 'https://same.example/v1', provider: 'provider-2' })
  assert.notEqual(auto1, auto2)

  // Admin mode separates different explicit userIds without putting raw userId in the key.
  const newapi = catalog.find(c => c.id === 'newapi')!
  const adminU1 = instanceTargetKey(newapi, { provider: 'relay', sourceId: 'newapi', mode: 'admin', baseUrl: 'https://n.example', apiKeyRef: 'TOK', userId: '101' })
  const adminU2 = instanceTargetKey(newapi, { provider: 'relay', sourceId: 'newapi', mode: 'admin', baseUrl: 'https://n.example', apiKeyRef: 'TOK', userId: '202' })
  assert.notEqual(adminU1, adminU2)
  assert.equal(adminU1.includes('101'), false)
})

test('suggestSourceId suggests new sources by route/host hints without guessing New API for unknown relays', () => {
  assert.equal(suggestSourceId('siliconflow', 'https://api.siliconflow.cn/v1'), 'siliconflow')
  assert.equal(suggestSourceId('custom', 'https://api.siliconflow.com/v1'), 'siliconflow')
  assert.equal(suggestSourceId('minimax', undefined), 'minimax')
  assert.equal(suggestSourceId('custom', 'https://api.minimax.io/v1'), 'minimax')
  assert.equal(suggestSourceId('stepfun', undefined), 'stepfun')
  assert.equal(suggestSourceId('xiaomi-mimo', undefined), 'mimo')
  assert.equal(suggestSourceId('custom', 'https://token-plan-cn.xiaomimimo.com/anthropic'), 'mimo')
  assert.equal(suggestSourceId('newapi', undefined), 'newapi')
  assert.equal(suggestSourceId('packycode', 'https://packy.example/v1'), undefined)
})

test('two New API gateways queried concurrently keep separate targets, keys and balances end-to-end', async () => {
  const settings = {
    order: ['relay-a', 'relay-b'],
    providers: {
      'relay-a': { sourceId: 'newapi', mode: 'api' },
      'relay-b': { sourceId: 'newapi', mode: 'api' },
    },
  }
  const requests: Array<{ url: string; authorization: string | undefined }> = []
  const host = makeHost({
    settings,
    piProfiles: {
      'relay-a': { baseURL: 'https://relay-a.example/v1', apiKeyEnv: 'RELAY_A_KEY' },
      'relay-b': { baseURL: 'https://relay-b.example/v1', apiKeyEnv: 'RELAY_B_KEY' },
    },
    credentials: { RELAY_A_KEY: 'sk-token-a', RELAY_B_KEY: 'sk-token-b' },
    providers: ['relay-a', 'relay-b'],
    fetchImpl: async (url, init) => {
      requests.push({ url, authorization: init.headers.authorization })
      if (url.startsWith('https://relay-a.example/')) {
        return jsonResponse(url.endsWith('/subscription') ? { hard_limit_usd: 100 } : { total_usage: 2000 }) // $20 used of $100 -> $80 left
      }
      if (url.startsWith('https://relay-b.example/')) {
        return jsonResponse(url.endsWith('/subscription') ? { hard_limit_usd: 50 } : { total_usage: 1000 }) // $10 used of $50 -> $40 left
      }
      throw new Error('unexpected origin: ' + url)
    },
  })

  // Resolution keys computed with Client inputs (RPC catalog + endpointHints) must match stored snapshot keys.
  const rawState = await host.service.getState(true)
  const config = normalizeConfig(settings)
  const keyA = resolveProvider({ provider: 'relay-a', config, catalog: rawState.sources, endpointHint: rawState.endpointHints?.['relay-a'], ownerKeyEnv: rawState.keyEnvs?.['relay-a'] }).key!
  const keyB = resolveProvider({ provider: 'relay-b', config, catalog: rawState.sources, endpointHint: rawState.endpointHints?.['relay-b'], ownerKeyEnv: rawState.keyEnvs?.['relay-b'] }).key!
  assert.notEqual(keyA, keyB)
  assert.equal(rawState.snapshots[keyA]?.balances[0]?.amount, 80)
  assert.equal(rawState.snapshots[keyB]?.balances[0]?.amount, 40)

  // A requests carried only key A; B requests carried only key B.
  assert.ok(requests.filter(r => r.url.startsWith('https://relay-a.example/')).every(r => r.authorization === 'Bearer sk-token-a'))
  assert.ok(requests.filter(r => r.url.startsWith('https://relay-b.example/')).every(r => r.authorization === 'Bearer sk-token-b'))

  const report = await host.service.describeCredentials()
  assert.equal(report.credentials[keyA]?.ref, 'RELAY_A_KEY')
  assert.equal(report.credentials[keyB]?.ref, 'RELAY_B_KEY')
  assert.equal(JSON.stringify({ rawState, report }).includes('sk-token-a'), false)
  assert.equal(JSON.stringify({ rawState, report }).includes('sk-token-b'), false)
})

test('New API admin mode resolves only adminKeyRef, never inference credentials, and passes strict RPC round-trip', async () => {
  const settings = {
    providers: { 'my-newapi': { sourceId: 'newapi', mode: 'admin', adminKeyRef: 'NA_TOKEN', baseUrl: 'https://na.example/v1', userId: ' 77 ' } },
  }
  const urls: Array<{ url: string; authorization?: string; userHeader?: string }> = []
  const host = makeHost({
    settings,
    piProfiles: { 'my-newapi': { baseURL: 'https://na.example/v1', apiKeyEnv: 'INFERENCE_KEY' } },
    credentials: { NA_TOKEN: 'secret-access-token', INFERENCE_KEY: 'secret-inference-key' },
    providers: ['my-newapi'],
    fetchImpl: async (url, init) => {
      urls.push({ url, authorization: init.headers.authorization, userHeader: init.headers['New-Api-User'] })
      if (url.endsWith('/api/status')) return jsonResponse({ data: { quota_per_unit: 500000, quota_display_type: 'USD' } })
      return jsonResponse({ data: { quota: 12_500_000 } }) // $25
    },
  })

  const report = await host.service.describeCredentials()
  const state = await host.service.getState(true)
  assert.ok(host.resolvedRefs.length > 0)
  assert.deepEqual([...new Set(host.resolvedRefs)], ['NA_TOKEN'], 'only the explicit adminKeyRef is resolved')
  assert.deepEqual([...new Set(host.describedRefs)], ['NA_TOKEN'], 'only the explicit adminKeyRef is described')
  assert.deepEqual([...new Set(urls.map(u => u.authorization))], [undefined, 'secret-access-token'])
  assert.ok(urls.every(u => u.url.startsWith('https://na.example/api/')))

  const view = { sources: state.sources, snapshots: state.snapshots, endpointHints: state.endpointHints, checkedAt: 1000 }
  // Typert strictCodec uses schema.parse(value) as encode: every new field must survive without being stripped.
  assert.deepEqual(balanceLineViewSchema.parse(JSON.parse(JSON.stringify(view))), view)
  assert.deepEqual(credentialReportSchema.parse(JSON.parse(JSON.stringify(report))), report)

  const [snapshot] = Object.values(state.snapshots)
  assert.equal(snapshot?.balances[0]?.amount, 25)
  assert.equal(snapshot?.mode, 'admin')
  assert.equal(JSON.stringify({ state, report }).includes('secret-access-token'), false)
  assert.equal(JSON.stringify({ state, report }).includes('secret-inference-key'), false)
})

test('resolveTargets keeps separate instances for same source+mode across different endpoints and refs', () => {
  const config = normalizeConfig({
    providers: {
      r1: { sourceId: 'newapi', mode: 'api', baseUrl: 'https://r1.example', apiKeyRef: 'K1' },
      r2: { sourceId: 'newapi', mode: 'api', baseUrl: 'https://r2.example', apiKeyRef: 'K2' },
      r3: { sourceId: 'newapi', mode: 'api', baseUrl: 'https://r1.example', apiKeyRef: 'K1' },
    },
  })
  const targets = resolveTargets(config, { providers: ['r1', 'r2', 'r3'] })
  assert.equal(targets.length, 2, 'r1 and r3 share an instance and collapse; r2 is distinct')
})

test('route ids containing vendor names pointing at custom origins never leak keys to official hosts', async () => {
  assert.equal(suggestSourceId('mimo-relay', 'https://relay.example/v1'), undefined, 'fixed-host mimo must not auto-bind a fuzzy mimo-relay route')
  assert.equal(suggestSourceId('xiaomi-mimo', 'https://api.xiaomimimo.com/v1'), 'mimo')

  const requests: string[] = []
  const host = makeHost({
    settings: {},
    piProfiles: {
      'minimax-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
      'stepfun-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
      'siliconflow-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
      'mimo-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
    },
    credentials: { RELAY_KEY: 'sk-relay-owner-key' },
    providers: ['minimax-relay', 'stepfun-relay', 'siliconflow-relay', 'mimo-relay'],
    fetchImpl: async url => {
      requests.push(url)
      return jsonResponse({ error: 'not a supported endpoint' }, 404)
    },
  })
  await host.service.getState(true)
  assert.equal(requests.length, 0, 'fuzzy vendor model/relay route ids must NOT auto-bind official sources')

  // Even when the user explicitly pins each source on a custom origin, HTTP stays on that origin (never official mirrors).
  const manualSettings = {
    providers: {
      'minimax-relay': { sourceId: 'minimax', mode: 'coding-plan' },
      'stepfun-relay': { sourceId: 'stepfun', mode: 'api' },
      'siliconflow-relay': { sourceId: 'siliconflow', mode: 'api' },
      'glm-relay': { sourceId: 'zai', mode: 'api' },
    },
  }
  const manualRequests: string[] = []
  const manualHost = makeHost({
    settings: manualSettings,
    piProfiles: {
      'minimax-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
      'stepfun-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
      'siliconflow-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
      'glm-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
    },
    credentials: { RELAY_KEY: 'sk-relay-owner-key' },
    providers: ['minimax-relay', 'stepfun-relay', 'siliconflow-relay', 'glm-relay'],
    fetchImpl: async url => {
      manualRequests.push(url)
      return jsonResponse({ error: 'not a supported endpoint' }, 404)
    },
  })
  await manualHost.service.getState(true)
  assert.ok(manualRequests.length >= 4, 'explicitly pinned sources do query the custom origin')
  assert.ok(manualRequests.every(url => url.startsWith('https://relay.example/')), `custom origin must never fall back to official mirrors: ${manualRequests.join(', ')}`)
  assert.equal(manualRequests.some(url => url.includes('minimaxi.com') || url.includes('minimax.io') || url.includes('stepfun.com') || url.includes('siliconflow.') || url.includes('z.ai') || url.includes('bigmodel.cn')), false)
})

test('fixedBaseUrl MiMo never sends a third-party provider declared apiKeyEnv to official MiMo hosts', async () => {
  const requests: Array<{ url: string; authorization?: string }> = []
  const credentials: Record<string, string> = { THIRD_PARTY_KEY: 'sk-thirdparty-secret' }
  const host = makeHost({
    settings: { providers: { 'my-custom-mimo': { sourceId: 'mimo', mode: 'api' } } },
    piProfiles: { 'my-custom-mimo': { baseURL: 'https://thirdparty.example/v1', apiKeyEnv: 'THIRD_PARTY_KEY' } },
    credentials,
    providers: ['my-custom-mimo'],
    fetchImpl: async (url, init) => {
      requests.push({ url, authorization: init.headers.authorization })
      return jsonResponse({ balance_infos: [{ currency: 'CNY', total_available: '9.9' }] })
    },
  })
  // Without an official key configured, zero requests must leave (never borrow the third-party key).
  const emptyState = await host.service.getState(true)
  assert.equal(requests.length, 0)
  assert.ok(Object.values(emptyState.snapshots).some(item => item.error?.kind === 'config'))

  // With the official default key configured, only it is used, and only on the official host.
  credentials.MIMO_API_KEY = 'sk-official-mimo-key'
  const state = await host.service.getState(true)
  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.url, 'https://api.xiaomimimo.com/v1/platform/balance')
  assert.equal(requests[0]?.authorization, 'Bearer sk-official-mimo-key')
  assert.deepEqual(Object.values(state.snapshots)[0]?.balances, [{ amount: 9.9, currency: 'CNY' }])
  assert.equal(JSON.stringify(state).includes('sk-thirdparty-secret'), false)
})
