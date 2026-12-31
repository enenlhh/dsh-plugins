import test from 'node:test'
import assert from 'node:assert/strict'

import { createBalanceLine, type PluginContextLike } from '../../src/index.ts'
import type { FetchLike } from '../../src/host/read.ts'
import { BalanceLineStore } from '../../src/host/refresh.ts'
import { findSource } from '../../src/host/sources/index.ts'
import { signBalanceRequest } from '../../src/host/sources/volcengine.ts'
import { normalizeConfig } from '../../src/shared/config.ts'
import { resolveTargets } from '../../src/host/targets.ts'

const NOW = Date.UTC(2026, 10, 20, 13, 31, 54)
const BALANCE_PAYLOAD = { Result: { AvailableBalance: 128.5, CashBalance: 100, Currency: 'CNY' } }

interface CapturedRequest {
  url: string
  headers: Record<string, string>
  redirect: 'error' | undefined
}

function harness(options: {
  providers: string[]
  pluginConfig?: Record<string, unknown>
  otherSettings?: Record<string, unknown>
  credentials?: Record<string, string>
  credentialService?: {
    resolve(ref: string): Promise<{ value: string; source: string } | undefined>
    describe(ref: string): Promise<{ configured: boolean; source?: string; writable: boolean }>
  }
  fetchImpl?: FetchLike
  credentialFallback?: false | { environment?: Record<string, string | undefined> }
}) {
  const credentialsMap = options.credentials ?? {}
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const cleanups: Array<() => void> = []
  const settings = { 'balance-line': options.pluginConfig ?? {}, ...(options.otherSettings ?? {}) }

  const ctx = {
    get(name: string) {
      if (name === 'credentials') {
        if (options.credentialService !== undefined) return options.credentialService
        return {
          resolve: async (ref: string) => (credentialsMap[ref] === undefined ? undefined : { value: credentialsMap[ref]!, source: 'store' }),
          describe: async (ref: string) => ({ configured: credentialsMap[ref] !== undefined, source: 'store', writable: true }),
        }
      }
      if (name === 'llm') return { listProviders: () => options.providers.map(id => ({ id })) }
      if (name === 'configEditor') {
        return {
          entries: () => Object.entries(settings).map(([id, entryConfig]) => ({ options: { id }, fiber: { config: entryConfig } })),
        }
      }
      return undefined
    },
    on(event: string, handler: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? []
      list.push(handler)
      listeners.set(event, list)
      return () => undefined
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
    provide() {},
    timeout: () => () => {},
    interval: () => () => {},
  } as unknown as PluginContextLike

  const requests: CapturedRequest[] = []
  const fetchImpl: FetchLike = options.fetchImpl ?? (async (_url, _init) => {
    const body = BALANCE_PAYLOAD
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body)).buffer }
  })

  const service = createBalanceLine(ctx, {
    config: { get: () => options.pluginConfig ?? {} },
    now: () => NOW,
    fetch: async (url, init) => {
      requests.push({ url, headers: init.headers, redirect: init.redirect })
      return fetchImpl(url, init)
    },
    credentialFallback: options.credentialFallback ?? false,
  })

  return {
    service,
    requests,
    dispose() { for (const cleanup of cleanups.reverse()) cleanup() },
  }
}

test('volcengine happy path signs only to official billing host with redirect error and reports ready pair', async () => {
  const h = harness({ providers: ['volces'], credentials: { VOLC_ACCESS_KEY: 'AKLT-test', VOLC_SECRET_KEY: 'SK-test' } })
  try {
    const state = await h.service.getState(true)
    assert.equal(h.requests.length, 1)
    assert.equal(h.requests[0]?.url, 'https://billing.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01')
    assert.equal(h.requests[0]?.redirect, 'error')
    assert.ok(h.requests[0]?.headers.authorization?.includes('Credential=AKLT-test/'))
    assert.deepEqual(state.snapshots['volcengine:api']?.balances, [{ amount: 128.5, currency: 'CNY', toppedUp: 100 }])

    const report = await h.service.describeCredentials()
    assert.equal(report.credentials['volcengine:api']?.configured, true)
    assert.equal(report.credentials['volcengine:api']?.secretMissing, false)
    assert.equal(JSON.stringify({ state, report }).includes('SK-test'), false)
    assert.equal(JSON.stringify({ state, report }).includes('AKLT-test'), false)
  } finally {
    h.dispose()
  }
})

test('volcengine refuses to call fetch when either AK or SK is missing and reports configured=false', async () => {
  const partialPairs: Record<string, string>[] = [{ VOLC_ACCESS_KEY: 'AK-only' }, { VOLC_SECRET_KEY: 'SK-only' }]
  for (const credentials of partialPairs) {
    const h = harness({ providers: ['volces'], credentials })
    try {
      const state = await h.service.getState(true)
      assert.equal(h.requests.length, 0)
      assert.equal(state.snapshots['volcengine:api']?.error?.kind, 'config')
      const report = await h.service.describeCredentials()
      assert.equal(report.credentials['volcengine:api']?.configured, false)
    } finally {
      h.dispose()
    }
  }
})

test('volcengine secretKeyRef override signs with the chosen SK and skips inference VOLCES_API_KEY', async () => {
  let skUsed = ''
  const h = harness({
    providers: ['volces'],
    credentials: { VOLC_ACCESS_KEY: 'AK-main', CUSTOM_SK_B: 'SK-alt-account-b', VOLC_SECRET_KEY: 'SK-default', VOLCES_API_KEY: 'inference-only' },
    pluginConfig: { providers: { volces: { mode: 'api', apiKeyRef: 'VOLC_ACCESS_KEY', secretKeyRef: 'CUSTOM_SK_B' } } },
    fetchImpl: async (url, init) => {
      // Verify the signature was derived from SK-alt-account-b, not SK-default or inference key.
      const expected = signBalanceRequest('AK-main', 'SK-alt-account-b', NOW)
      if (init.headers.authorization !== expected.headers.authorization) throw new Error('wrong SK used for signature')
      skUsed = 'CUSTOM_SK_B'
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(BALANCE_PAYLOAD)).buffer }
    },
  })
  try {
    const state = await h.service.getState(true)
    assert.equal(skUsed, 'CUSTOM_SK_B')
    const snapshot = Object.values(state.snapshots).find(item => item.sourceId === 'volcengine' && item.mode === 'api')
    assert.equal(snapshot?.balances[0]?.amount, 128.5)
    const report = await h.service.describeCredentials()
    assert.equal(Object.values(report.credentials).find(item => item.secretRef !== undefined)?.secretRef, 'CUSTOM_SK_B')
    assert.equal(JSON.stringify({ state, report }).includes('SK-alt-account-b'), false)
  } finally {
    h.dispose()
  }
})

test('volcengine end-to-end failures never leak SK or SK prefixes into RPC snapshot or credential report', async () => {
  const sk = 'SK-LIVE-LIKE-SECRET-abcdef123456'
  const ak = 'AK-LIVE-LIKE-123456'
  const scenarios: Array<{ name: string; response: { ok: boolean; status: number; text: string }; kind: string; detailExact?: string }> = [
    {
      name: 'http 200 auth envelope quoting SK',
      response: { ok: true, status: 200, text: JSON.stringify({ ResponseMetadata: { Error: { Code: 'SignatureDoesNotMatch', Message: `bad signature for ${sk}` } } }) },
      kind: 'auth', detailExact: 'volcengine SignatureDoesNotMatch',
    },
    { name: 'http 401', response: { ok: false, status: 401, text: sk }, kind: 'auth', detailExact: 'HTTP 401' },
    { name: 'http 500', response: { ok: false, status: 500, text: sk }, kind: 'http', detailExact: 'HTTP 500' },
    { name: 'non-JSON body starting with SK', response: { ok: true, status: 200, text: `${sk}" broken-json` }, kind: 'parse', detailExact: 'Invalid JSON response' },
    { name: 'oversized body', response: { ok: true, status: 200, text: 'x'.repeat(1_048_577) }, kind: 'parse', detailExact: 'Response body too large' },
  ]

  for (const scenario of scenarios) {
    let calls = 0
    const h = harness({
      providers: ['volces'],
      credentials: { VOLC_ACCESS_KEY: ak, VOLC_SECRET_KEY: sk },
      fetchImpl: async (url, init) => {
        calls += 1
        assert.equal(init.redirect, 'error', `${scenario.name}: redirect must be error`)
        assert.ok(url.startsWith('https://billing.volcengineapi.com/'))
        return {
          ok: scenario.response.ok,
          status: scenario.response.status,
          arrayBuffer: async () => new TextEncoder().encode(scenario.response.text).buffer,
        }
      },
    })
    try {
      const state = await h.service.getState(true)
      assert.equal(calls, 1, scenario.name)
      const err = state.snapshots['volcengine:api']?.error
      assert.equal(err?.kind, scenario.kind, scenario.name)
      if (scenario.detailExact !== undefined) assert.equal(err?.detail, scenario.detailExact, scenario.name)
      const report = await h.service.describeCredentials()
      const serialized = JSON.stringify({ state, report })
      assert.equal(serialized.includes(sk), false, `${scenario.name}: leaked full SK`)
      assert.equal(serialized.includes(sk.slice(0, 8)), false, `${scenario.name}: leaked SK prefix`)
      assert.equal(serialized.includes(ak), false, `${scenario.name}: leaked AK`)
    } finally {
      h.dispose()
    }
  }
})

test('volcengine ignores baseUrl overrides for targets and keeps cache identity across credential baseUrl changes', async () => {
  const config = normalizeConfig({ providers: { volces: { mode: 'api', baseUrl: 'https://custom-ark-override.example/v3' } } })
  const targets = resolveTargets(config, { providers: ['volces'], endpointHints: { volces: 'https://ark.cn-beijing.volces.com/api/v3' } })
  assert.equal(targets.length, 1)
  assert.equal(targets[0]?.sourceId, 'volcengine')
  assert.equal(targets[0]?.baseUrl, undefined, 'fixedBaseUrl source target must not carry baseUrl')
  assert.equal(targets[0]?.baseUrlPinned, undefined)

  // Direct store check: credential.baseUrl drift does not change identity for fixedBaseUrl sources.
  const source = findSource('volcengine')
  assert.ok(source)
  let nowMs = 1_000_000
  let reads = 0
  let credentialBaseUrl = 'https://first.example'
  const store = new BalanceLineStore({
    clock: { now: () => nowMs, after: () => () => {}, every: () => () => {} },
    policy: () => ({ intervalMinutes: 5, turnEndDelayMs: 2000, minIntervalSeconds: 60 }),
    targets: () => [{ key: 'volcengine:api', sourceId: 'volcengine', mode: 'api' }],
    findSource: () => source,
    credentials: {
      resolve: async () => ({ apiKey: 'AK1', secret: { value: 'SK1', ref: 'VOLC_SECRET_KEY' }, ref: 'VOLC_ACCESS_KEY', origin: 'store', baseUrl: credentialBaseUrl }),
    },
    read: async () => { reads += 1; return { balances: [{ amount: 50, currency: 'CNY' }], windows: [] } },
  })
  await store.refresh('volcengine:api', { force: true })
  assert.equal(reads, 1)
  credentialBaseUrl = 'https://second.example'
  await store.refresh('volcengine:api')
  assert.equal(reads, 1, 'changing baseUrl on a fixed-origin source must not invalidate cached reading')
  assert.equal(store.snapshot('volcengine:api')?.balances[0]?.amount, 50)
})

test('custom-origin providers without owner apiKeyEnv never send official keys (c2a01b1 boundary)', async () => {
  const officialKeys: Record<string, string> = {
    MOONSHOT_API_KEY: 'official-moonshot-key',
    KIMI_API_KEY: 'official-kimi-key',
    ZAI_API_KEY: 'official-zai-key',
    DEEPSEEK_API_KEY: 'official-deepseek-key',
  }
  const scenarios = [
    { provider: 'moonshotai', baseURL: 'https://relay.example/v1' },
    { provider: 'kimi-coding', baseURL: 'https://relay.example/coding/v1' },
    { provider: 'deepseek-official', baseURL: 'https://relay.example/v1' },
  ]
  for (const scenario of scenarios) {
    const h = harness({
      providers: [scenario.provider],
      otherSettings: { 'llm-pi-ai': { providers: { [scenario.provider]: { baseURL: scenario.baseURL } } } },
      credentials: officialKeys,
    })
    try {
      const state = await h.service.getState(true)
      assert.equal(h.requests.length, 0, `${scenario.provider} must not be polled with official defaults`)
      const report = await h.service.describeCredentials()
      for (const value of Object.values(officialKeys)) {
        assert.equal(JSON.stringify({ state, report }).includes(value), false)
      }
    } finally {
      h.dispose()
    }
  }

  // Plain http official-looking host is not a default-ref origin when no apiKeyEnv is declared.
  const httpZai = harness({
    providers: ['zai'],
    otherSettings: { 'llm-pi-ai': { providers: { zai: { baseURL: 'http://api.z.ai/api/coding/paas/v4' } } } },
    credentials: { ZAI_API_KEY: 'official-zai-key' },
  })
  try {
    await httpZai.service.getState(true)
    assert.equal(httpZai.requests.length, 0, 'http:// non-https origin must not receive default refs')
  } finally {
    httpZai.dispose()
  }

  // Explicit owner apiKeyEnv on a custom origin IS the owner's choice and is used only there.
  const ownerRelay = harness({
    providers: ['my-relay'],
    pluginConfig: { providers: { 'my-relay': { sourceId: 'sub2api', mode: 'api' } } },
    otherSettings: { 'llm-pi-ai': { providers: { 'my-relay': { baseURL: 'https://my-gateway.example/v1', apiKeyEnv: 'RELAY_OWN_KEY' } } } },
    credentials: { RELAY_OWN_KEY: 'relay-specific-secret', DEEPSEEK_API_KEY: 'unrelated-official' },
    fetchImpl: async (url, init) => {
      assert.equal(init.headers.authorization, 'Bearer relay-specific-secret')
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ balance: 7 })).buffer }
    },
  })
  try {
    // Sub2API protocol fields use wallet balance; custom fetch returns balance: 7.
    const state = await ownerRelay.service.getState(true)
    assert.equal(Object.values(state.snapshots)[0]?.balances[0]?.amount, 7)
  } finally {
    ownerRelay.dispose()
  }
})

test('unknown custom gateways produce no pollable target unless sourceId is chosen explicitly', () => {
  const config = normalizeConfig({ providers: { 'plain-relay': {} } })
  const targets = resolveTargets(config, { providers: ['plain-relay'], endpointHints: { 'plain-relay': 'https://plain-relay.example/v1' } })
  assert.deepEqual(targets, [])

  const explicit = normalizeConfig({ providers: { 'plain-relay': { sourceId: 'sub2api' } } })
  const explicitTargets = resolveTargets(explicit, { providers: ['plain-relay'], endpointHints: { 'plain-relay': 'https://plain-relay.example/v1' } })
  assert.equal(explicitTargets.length, 1)
  assert.equal(explicitTargets[0]?.sourceId, 'sub2api')
  assert.equal(explicitTargets[0]?.baseUrl, 'https://plain-relay.example')
})
