import test from 'node:test'
import assert from 'node:assert/strict'

import { createBalanceLine, type PluginContextLike } from '../../src/index.ts'
import { normalizeConfig, suggestSourceId } from '../../src/shared/config.ts'
import { resolveProvider } from '../../src/shared/providers.ts'
import { toSourceCatalog } from '../../src/host/catalog.ts'
import { resolveTargets } from '../../src/host/targets.ts'
import { BalanceLineStore } from '../../src/host/refresh.ts'
import { findSource } from '../../src/host/sources/index.ts'
import { newapi, parseNewApiStatusPolicy, readNewApiUsage } from '../../src/host/sources/newapi.ts'
import { stepfun } from '../../src/host/sources/stepfun.ts'
import { volcengine } from '../../src/host/sources/volcengine.ts'
import { minimax } from '../../src/host/sources/minimax.ts'
import { SourceError } from '../../src/host/sources/types.ts'
import { readUsage, type FetchLike, type HttpResponseLike } from '../../src/host/read.ts'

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
  piProfiles: Record<string, { baseURL?: string; apiKeyEnv?: string }>
  credentials: Record<string, string>
  providers: string[]
  fetchImpl: FetchLike
}) {
  const resolvedRefs: string[] = []
  const ctx: PluginContextLike = {
    get: name => {
      if (name === 'llm') return { listProviders: () => options.providers.map(id => ({ id })) }
      if (name === 'configEditor') {
        return {
          entries: () => [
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
          describe: async (ref: string) => ({ configured: options.credentials[ref] !== undefined, source: 'store', writable: true }),
        }
      }
      return undefined
    },
    on: () => () => undefined,
    provide: () => undefined,
    effect: callback => { callback() },
    timeout: () => () => undefined,
    interval: () => () => undefined,
  }
  const service = createBalanceLine(ctx, { fetch: options.fetchImpl, credentialFallback: false, config: { get: () => options.settings } })
  return { service, resolvedRefs }
}

test('exact official host beats loose model-name route hints; zai never mirrors relay keys to official hosts', async () => {
  assert.equal(suggestSourceId('glm-4', 'https://openrouter.ai/api/v1'), 'openrouter')
  assert.equal(suggestSourceId('minimax-m2', 'https://openrouter.ai/api/v1'), 'openrouter')
  assert.equal(suggestSourceId('minimax-relay', 'https://relay.example/v1'), undefined, 'fuzzy minimax relay name is not an exact official route id')
  assert.equal(suggestSourceId('openai', 'https://gateway.example/v1'), undefined, 'openai-named custom gateway is not official OpenAI')

  const urls: string[] = []
  const host = makeHost({
    settings: { providers: { 'glm-relay': { sourceId: 'zai', mode: 'api' } } },
    piProfiles: { 'glm-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'GLM_RELAY_KEY' } },
    credentials: { GLM_RELAY_KEY: 'relay-secret-key' },
    providers: ['glm-relay'],
    fetchImpl: async url => { urls.push(url); return jsonResponse({}, 404) },
  })
  await host.service.getState(true)
  assert.ok(urls.length > 0)
  assert.ok(urls.every(url => url.startsWith('https://relay.example/')), `zai must not mirror a custom-origin key to official hosts: ${urls.join(', ')}`)
})

test('two providers on the same official origin with different apiKeyEnv are isolated end-to-end and match Client key', async () => {
  const requests: string[] = []
  const host = makeHost({
    settings: {},
    piProfiles: {
      'ds-work': { baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'DS_WORK_KEY' },
      'ds-home': { baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'DS_HOME_KEY' },
    },
    credentials: { DS_WORK_KEY: 'sk-work', DS_HOME_KEY: 'sk-home' },
    providers: ['ds-work', 'ds-home'],
    fetchImpl: async (url, init) => {
      requests.push(init.headers.authorization ?? '')
      const amount = init.headers.authorization === 'Bearer sk-work' ? '100' : '200'
      return jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: amount }] })
    },
  })
  const state = await host.service.getState(true)
  assert.equal(Object.keys(state.snapshots).length, 2)
  assert.equal(requests.length, 2)

  const config = normalizeConfig({})
  const keyWork = resolveProvider({ provider: 'ds-work', config, catalog: state.sources, endpointHint: state.endpointHints?.['ds-work'], ownerKeyEnv: state.keyEnvs?.['ds-work'] }).key!
  const keyHome = resolveProvider({ provider: 'ds-home', config, catalog: state.sources, endpointHint: state.endpointHints?.['ds-home'], ownerKeyEnv: state.keyEnvs?.['ds-home'] }).key!
  assert.notEqual(keyWork, keyHome)
  assert.equal(state.snapshots[keyWork]?.balances[0]?.amount, 100)
  assert.equal(state.snapshots[keyHome]?.balances[0]?.amount, 200)
})

test('owner apiKeyEnv without baseURL is respected and never falls back to default key when missing', async () => {
  // Case A: declared owner key is configured -> used, default key untouched.
  const authHeaders: string[] = []
  const first = makeHost({
    settings: { providers: { deepseek: { mode: 'api' } } },
    piProfiles: { deepseek: { apiKeyEnv: 'CUSTOM_DS_KEY' } },
    credentials: { CUSTOM_DS_KEY: 'custom-ds-secret', DEEPSEEK_API_KEY: 'default-ds-secret' },
    providers: ['deepseek'],
    fetchImpl: async (_url, init) => {
      authHeaders.push(init.headers.authorization ?? '')
      return jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: '5' }] })
    },
  })
  const s1 = await first.service.getState(true)
  assert.deepEqual(authHeaders, ['Bearer custom-ds-secret'])
  assert.equal(Object.values(s1.snapshots)[0]?.balances[0]?.amount, 5)

  // Case B: declared owner key is missing while default key exists -> zero HTTP, config error.
  const headersB: string[] = []
  const second = makeHost({
    settings: { providers: { deepseek: { mode: 'api' } } },
    piProfiles: { deepseek: { apiKeyEnv: 'MISSING_CUSTOM_KEY' } },
    credentials: { DEEPSEEK_API_KEY: 'default-ds-secret' },
    providers: ['deepseek'],
    fetchImpl: async (_url, init) => { headersB.push(init.headers.authorization ?? ''); return jsonResponse({}) },
  })
  const s2 = await second.service.getState(true)
  assert.deepEqual(headersB, [])
  assert.equal(Object.values(s2.snapshots)[0]?.error?.kind, 'config')
})

test('New API uses the same canonical site and client key for inherited and pinned paths', async () => {
  const requests: string[] = []
  const host = makeHost({
    settings: { providers: {
      inherited: { sourceId: 'newapi', mode: 'api' },
      pinned: { sourceId: 'newapi', mode: 'api', baseUrl: 'https://gateway.example/team/v1/' },
      other: { sourceId: 'newapi', mode: 'api' },
    } },
    piProfiles: {
      inherited: { baseURL: 'https://gateway.example/team/v1?ignored=foo#bar', apiKeyEnv: 'RELAY' },
      pinned: { baseURL: 'https://gateway.example/team/v1', apiKeyEnv: 'RELAY' },
      other: { baseURL: 'https://gateway.example/team/v2/v1', apiKeyEnv: 'RELAY' },
    },
    credentials: { RELAY: 'mock-relay' },
    providers: ['inherited', 'pinned', 'other'],
    fetchImpl: async url => {
      requests.push(new URL(url).pathname)
      return jsonResponse(url.endsWith('/usage') ? { total_usage: 200 } : { hard_limit_usd: 15 })
    },
  })
  const view = await host.service.getState(false)
  assert.deepEqual(requests.sort(), ['/team', '/team/v2'].flatMap(prefix =>
    ['/dashboard/billing/subscription', '/dashboard/billing/usage'].map(suffix => prefix + suffix)).sort())
  assert.equal(Object.keys(view.snapshots).length, 2)
  for (const provider of ['inherited', 'other']) {
    const key = resolveProvider({ provider, config: normalizeConfig({ providers: { [provider]: { sourceId: 'newapi', mode: 'api' } } }),
      catalog: view.sources, endpointHint: view.endpointHints?.[provider], ownerKeyEnv: view.keyEnvs?.[provider] }).key!
    assert.equal(view.snapshots[key]?.balances[0]?.amount, 13)
  }
})

test('New API explicit sub-path base URLs on the same origin get distinct instance keys', () => {
  const config = normalizeConfig({
    providers: {
      a: { sourceId: 'newapi', mode: 'admin', baseUrl: 'https://shared.example/inst-a/v1', adminKeyRef: 'TOK', userId: '1' },
      b: { sourceId: 'newapi', mode: 'admin', baseUrl: 'https://shared.example/inst-b/v1', adminKeyRef: 'TOK', userId: '1' },
    },
  })
  const targets = resolveTargets(config, { providers: ['a', 'b'] })
  assert.equal(targets.length, 2)
  assert.notEqual(targets[0]?.key, targets[1]?.key)
})

test('New API status calibration failures or unsupported currency modes never publish a guessed balance and keep stale value', async () => {
  assert.throws(() => parseNewApiStatusPolicy({ data: { quota_display_type: 'CNY' } }), SourceError)
  assert.throws(() => parseNewApiStatusPolicy({ data: { quota_display_type: 'CUSTOM' } }), SourceError)
  assert.throws(() => parseNewApiStatusPolicy({ success: false }), SourceError)

  // Direct readUsage: /api/status failure must prevent /api/user/self from running.
  const directUrls: string[] = []
  await assert.rejects(
    readUsage({ source: findSource('newapi')!, mode: 'admin', apiKey: 'tok', baseUrl: 'https://na.example', userId: '1' }, {
      fetch: async url => { directUrls.push(url); return jsonResponse({}, 500) },
    }),
    (error: unknown) => error instanceof SourceError && error.kind === 'http',
  )
  assert.deepEqual(directUrls, ['https://na.example/api/status'])

  // Store-level: after a good CNY balance, a later /api/status outage marks it stale with the old value instead of overwriting.
  let failStatus = false
  const host = makeHost({
    settings: { providers: { na: { sourceId: 'newapi', mode: 'admin', adminKeyRef: 'TOK', baseUrl: 'https://na.example/v1', userId: '1' } } },
    piProfiles: { na: { baseURL: 'https://na.example/v1', apiKeyEnv: 'INFERENCE' } },
    credentials: { TOK: 'access-tok' },
    providers: ['na'],
    fetchImpl: async url => {
      if (url.endsWith('/api/status')) {
        return failStatus ? jsonResponse({}, 503) : jsonResponse({ data: { quota_per_unit: 500000, quota_display_type: 'CNY', usd_exchange_rate: 7 } })
      }
      return jsonResponse({ data: { quota: 5_000_000 } }) // 10 USD * 7 = 70 CNY
    },
  })
  const good = await host.service.getState(true)
  assert.equal(Object.values(good.snapshots)[0]?.balances[0]?.amount, 70)
  failStatus = true
  const failed = await host.service.getState(true)
  const kept = Object.values(failed.snapshots)[0]
  assert.equal(kept?.stale, true)
  assert.equal(kept?.error !== undefined, true)
  assert.equal(kept?.balances[0]?.amount, 70, 'last known good balance must survive calibration failure')
})

test('New API HTTP-200 auth envelope triggers Bearer retry; query/hash stripped and trailing-dot OpenAI refused', async () => {
  const userCalls: Array<{ auth?: string }> = []
  await readNewApiUsage({ mode: 'admin', apiKey: 'tok', baseUrl: 'https://na.example/newapi/v1?tab=1#/console', userId: '9' }, async request => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/api/status')) return { data: { quota_per_unit: 500000 } }
    userCalls.push({ auth: request.headers.authorization })
    assert.equal(request.url, 'https://na.example/newapi/api/user/self')
    if (userCalls.length === 1) return { success: false, message: '未登录' }
    return { success: true, data: { quota: 500000 } }
  })
  assert.deepEqual(userCalls.map(c => c.auth), ['tok', 'Bearer tok'])

  assert.throws(() => newapi.request({ mode: 'api', apiKey: 'sk-x', baseUrl: 'https://api.openai.com./v1' }), (error: unknown) => error instanceof SourceError && error.kind === 'config')
})

test('StepFun multi-bucket credits aggregate totals instead of keeping first bucket used_percent', () => {
  const reading = stepfun.parse({
    schema_version: 1,
    plan: { family: 'token' },
    quota: {
      credit_buckets: [
        { type: 'subscription', total: 1000, remaining: 1000, used_percent: 0 },
        { type: 'subscription', total: 1000, remaining: 0, used_percent: 100 },
      ],
    },
  }, 'coding-plan')
  assert.equal(reading.windows[0]?.usedPercent, 50)
})

test('MiniMax api.minimax.cn official origin allows default ref and domestic plan host maps to domestic admin origin', async () => {
  const catalog = toSourceCatalog()
  const entry = catalog.find(c => c.id === 'minimax')!
  assert.ok(entry.officialOrigins?.['coding-plan']?.includes('https://api.minimax.cn'))

  // Default MINIMAX_API_KEY works on api.minimax.cn without explicit apiKeyRef.
  const urls: string[] = []
  const host = makeHost({
    settings: {},
    piProfiles: { minimax: { baseURL: 'https://api.minimax.cn/v1' } },
    credentials: { MINIMAX_API_KEY: 'sk-cp-official' },
    providers: ['minimax'],
    fetchImpl: async url => {
      urls.push(url)
      return jsonResponse({ base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general', current_interval_remaining_percent: 50 }] })
    },
  })
  const state = await host.service.getState(true)
  assert.deepEqual(urls, ['https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains'])
  assert.ok(state.snapshots['minimax:coding-plan'] !== undefined)

  // Domestic plan host api.minimaxi.com maps to domestic admin host api.minimax.cn (not international .io).
  const admin = resolveProvider({
    provider: 'minimax',
    config: normalizeConfig({ providers: { minimax: { mode: 'admin', adminKeyRef: 'ADM' } } }),
    catalog,
    endpointHint: 'https://api.minimaxi.com/v1',
  })
  assert.equal(admin.baseUrl, 'https://api.minimax.cn')
  assert.equal(minimax.request({ mode: 'admin', apiKey: 'adm', baseUrl: admin.baseUrl }).url, 'https://api.minimax.cn/v1/admin/balance')
})

test('wallet targets do not lose cached reading across UTC month rollover (only OpenAI monthly spend does)', async () => {
  let clockMs = Date.UTC(2026, 0, 31, 23, 59)
  const targets = [
    { key: 'newapi:admin:abc', sourceId: 'newapi', mode: 'admin' as const, baseUrl: 'https://na.example' },
  ]
  const store = new BalanceLineStore({
    clock: { now: () => clockMs, after: () => () => {}, every: () => () => {} },
    policy: () => ({ intervalMinutes: 5, turnEndDelayMs: 2000, minIntervalSeconds: 60 }),
    targets: () => targets,
    findSource,
    credentials: { resolve: async () => ({ apiKey: 'tok', ref: 'TOK', origin: 'store' }) },
    read: async () => ({ balances: [{ amount: 50, currency: 'USD' }], windows: [] }),
  })
  await store.refreshAll()
  assert.equal(store.snapshots()['newapi:admin:abc']?.balances[0]?.amount, 50)
  clockMs = Date.UTC(2026, 1, 1, 0, 1)
  assert.equal(store.snapshots()['newapi:admin:abc']?.balances[0]?.amount, 50, 'wallet balance survives UTC month change')
  store.stop()
})

test('native llm-deepseek with a custom baseURL and apiKeyEnv reads that proxy, never official api.deepseek.com, with matching Client key', async () => {
  const requests: Array<{ url: string; auth?: string }> = []
  const ctx = {
    get(name: string) {
      if (name === 'llm') return { listProviders: () => [{ id: 'deepseek-official' }] }
      if (name === 'configEditor') {
        return { entries: () => [
          { options: { id: 'llm-deepseek' }, fiber: { config: { baseURL: 'https://my-ds-proxy.example/v1', apiKeyEnv: 'PROXY_DS_KEY' } } },
          { options: { id: 'llm-pi-ai' }, fiber: { config: { providers: {} } } },
        ] }
      }
      if (name === 'credentials') {
        return {
          resolve: async (ref: string) => ref === 'PROXY_DS_KEY'
            ? { value: 'proxy-secret-key', source: 'store' }
            : ref === 'DEEPSEEK_API_KEY' ? { value: 'official-secret-key', source: 'store' } : undefined,
          describe: async (ref: string) => ({ configured: ref === 'PROXY_DS_KEY', source: 'store', writable: true }),
        }
      }
      return undefined
    },
    on: () => () => undefined, provide: () => undefined, effect: (cb: () => void) => cb(), timeout: () => () => undefined, interval: () => () => undefined,
  } as unknown as PluginContextLike
  const service = createBalanceLine(ctx, {
    config: { get: () => ({}) }, credentialFallback: false,
    fetch: async (url, init) => {
      requests.push({ url, auth: init.headers.authorization })
      return jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: '33.5' }] })
    },
  })
  const state = await service.getState(true)
  assert.ok(requests.length > 0)
  assert.ok(requests.every(r => r.url.startsWith('https://my-ds-proxy.example/')), `must query the configured native baseURL origin, got: ${requests.map(r => r.url).join(', ')}`)
  assert.ok(requests.every(r => r.auth === 'Bearer proxy-secret-key'), 'must use the matching proxy apiKeyEnv')
  assert.equal(JSON.stringify(state).includes('proxy-secret-key'), false)

  const config = normalizeConfig({})
  const clientKey = resolveProvider({
    provider: 'deepseek-official', config, catalog: state.sources,
    endpointHint: state.endpointHints?.['deepseek-official'],
    ...(state.keyEnvs?.['deepseek-official'] === undefined ? {} : { ownerKeyEnv: state.keyEnvs['deepseek-official'] }),
  }).key!
  assert.ok(clientKey in state.snapshots, `Client key ${clientKey} must exist in snapshots ${Object.keys(state.snapshots).join(', ')}`)
  assert.equal(state.snapshots[clientKey]?.balances[0]?.amount, 33.5)
})

test('explicit mode override on a profile without baseURL keeps owner apiKeyEnv and never falls back to default key', async () => {
  const authHeaders: string[] = []
  const host = makeHost({
    settings: { providers: { 'kimi-code-x': { mode: 'api' } } },
    piProfiles: { 'kimi-code-x': { apiKeyEnv: 'OWNER_KIMI_KEY' } },
    credentials: { OWNER_KIMI_KEY: 'owner-kimi-secret', MOONSHOT_API_KEY: 'default-moonshot-secret' },
    providers: ['kimi-code-x'],
    fetchImpl: async (_url, init) => {
      authHeaders.push(init.headers.authorization ?? '')
      return jsonResponse({ code: 0, data: { available_balance: 12 } })
    },
  })
  await host.service.getState(true)
  assert.ok(authHeaders.length > 0, 'request is issued')
  assert.deepEqual([...new Set(authHeaders)], ['Bearer owner-kimi-secret'], 'uses owner apiKeyEnv, never default MOONSHOT_API_KEY')
})

test('Agent Plan bucket capacity rule: only numeric quota <= 0 skips; null/blank capacity keeps a valid Percent', () => {
  const parseBucket = (bucket: unknown) => {
    try {
      return volcengine.parse({ Result: { AFPFiveHour: bucket } }, 'coding-plan', { mode: 'coding-plan', apiKey: 'ak', secret: 'sk', variant: 'agent' }).windows
    } catch (error) {
      if (error instanceof SourceError && error.kind === 'parse') return []
      throw error
    }
  }

  assert.equal(parseBucket({ Quota: '0', Percent: 40 }).length, 0, 'string "0" is explicit zero')
  assert.equal(parseBucket({ Quota: 0, Percent: 40 }).length, 0, 'number 0 is explicit zero')
  assert.equal(parseBucket({ Quota: -1, Percent: 40 }).length, 0, 'numeric negative capacity is skipped')
  for (const q of [null, '', '   ', undefined]) {
    const ws = parseBucket(q === undefined ? { Percent: 40 } : { Quota: q, Percent: 40 })
    assert.equal(ws.length, 1, `capacity ${String(q)} must not discard valid Percent`)
    assert.equal(ws[0]?.usedPercent, 40)
  }
  assert.equal(parseBucket({ Quota: 100, Used: -5 }).length, 0, 'negative Used without Percent is rejected')
})
