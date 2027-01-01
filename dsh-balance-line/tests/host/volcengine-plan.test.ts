import test from 'node:test'
import assert from 'node:assert/strict'

import { createBalanceLine, type PluginContextLike } from '../../src/index.ts'
import { volcengine } from '../../src/host/sources/volcengine.ts'
import { readUsage, type FetchLike, type HttpResponseLike } from '../../src/host/read.ts'
import { normalizeConfig } from '../../src/shared/config.ts'
import { resolveProvider } from '../../src/shared/providers.ts'

function jsonResponse(body: unknown, status = 200): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body)).buffer,
  }
}

function makeHost(options: {
  settings?: Record<string, unknown>
  piProfiles: Record<string, { baseURL: string; apiKeyEnv?: string }>
  credentials: Record<string, string>
  providers: string[]
  fetchImpl: FetchLike
}) {
  const settings = options.settings ?? {}
  const ctx: PluginContextLike = {
    get: name => {
      if (name === 'llm') return { listProviders: () => options.providers.map(id => ({ id })) }
      if (name === 'configEditor') {
        return { entries: () => [{ options: { id: 'llm-pi-ai' }, fiber: { config: { providers: options.piProfiles } } }] }
      }
      if (name === 'credentials') {
        return {
          resolve: async (ref: string) => {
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
  return createBalanceLine(ctx, { fetch: options.fetchImpl, credentialFallback: false, config: { get: () => settings } })
}

const CODING_BODY = {
  Result: {
    QuotaUsage: [
      { Level: 'session', Percent: 15, ResetTimestamp: 1790000000 },
      { Level: 'weekly', Percent: 25, ResetTimestamp: 1790500000 },
      { Level: 'monthly', Percent: 35, ResetTimestamp: 1792000000 },
    ],
  },
}

const AGENT_BODY = {
  Result: {
    AFPFiveHour: { Quota: 100, Used: 40, ResetTime: 1790000000000 },
    AFPWeekly: { Quota: 200, Used: 60, ResetTime: 1790500000000 },
    AFPMonthly: { Quota: 400, Used: 120, ResetTime: 1792000000000 },
  },
}

test('volcengine coding-plan auto-detects from plan path, signs POST with AK/SK only, and matches Client key', async () => {
  const seen: Array<{ url: string; method?: string; body?: string; auth?: string }> = []
  const service = makeHost({
    piProfiles: { 'ark-plan': { baseURL: 'https://ark.cn-beijing.volces.com/api/coding/v3', apiKeyEnv: 'ARK_PLAN_KEY' } },
    credentials: { VOLC_ACCESS_KEY: 'AKLTmain', VOLC_SECRET_KEY: 'sk-secret-main', ARK_PLAN_KEY: 'inference-plan-key' },
    providers: ['ark-plan'],
    fetchImpl: async (url, init) => {
      seen.push({ url, method: init.method, body: init.body, auth: init.headers.authorization })
      return jsonResponse(CODING_BODY)
    },
  })
  const state = await service.getState(true)
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.method, 'POST')
  assert.equal(seen[0]?.body, '{}')
  assert.ok(seen[0]?.url.startsWith('https://open.volcengineapi.com/?Action=GetCodingPlanUsage'))
  assert.ok(seen[0]?.auth?.includes('Credential=AKLTmain/'), 'signs with VOLC_ACCESS_KEY')
  assert.equal(JSON.stringify(seen).includes('inference-plan-key'), false, 'inference key never leaves for control plane')
  assert.equal(JSON.stringify(seen).includes('sk-secret-main'), false, 'Secret Key never appears on wire')

  // Client-style resolveProvider uses RPC endpointHints (origin + path) and matches Host target key.
  const key = resolveProvider({
    provider: 'ark-plan', config: normalizeConfig({}), catalog: state.sources, endpointHint: state.endpointHints?.['ark-plan'],
  }).key!
  assert.ok(state.snapshots[key] !== undefined)
  assert.equal(state.snapshots[key]?.mode, 'coding-plan')
  assert.deepEqual(state.snapshots[key]?.windows.map(w => [w.id, w.usedPercent]), [['5h', 15], ['7d', 25], ['30d', 35]])
})

test('two Ark routes sharing one signing pair and plan perform one request', async () => {
  const actions: string[] = []
  const baseURL = 'https://ark.cn-beijing.volces.com/api/coding/v3'
  const service = makeHost({
    piProfiles: { first: { baseURL, apiKeyEnv: 'ONE' }, second: { baseURL, apiKeyEnv: 'TWO' } },
    credentials: { VOLC_ACCESS_KEY: 'mock-ak', VOLC_SECRET_KEY: 'mock-sk' },
    providers: ['first', 'second'],
    fetchImpl: async url => {
      actions.push(new URL(url).searchParams.get('Action')!)
      return jsonResponse(CODING_BODY)
    },
  })
  assert.equal(Object.keys((await service.getState(true)).snapshots).length, 1)
  assert.deepEqual(actions, ['GetCodingPlanUsage'])
})

test('Agent Plan validates a reported capacity before accepting percentages', () => {
  const reading = volcengine.parse({ Result: {
    AFPFiveHour: { Quota: 10, Used: 0, Percent: 0 },
    AFPWeekly: { Quota: 0, Used: 0, Percent: 0 },
    AFPMonthly: { Total: 0, Percent: 55 },
  } }, 'coding-plan', { mode: 'coding-plan', apiKey: 'mock', variant: 'agent' })
  assert.deepEqual(reading.windows, [{ id: '5h', usedPercent: 0 }])
})

test('Coding Plan and Agent Plan coexist as separate targets without cross-reading each other', async () => {
  const actions: string[] = []
  const service = makeHost({
    settings: { providers: { 'coding-p': { mode: 'coding-plan' }, 'agent-p': { mode: 'coding-plan' } } },
    piProfiles: {
      'coding-p': { baseURL: 'https://ark.cn-beijing.volces.com/api/coding/v3' },
      'agent-p': { baseURL: 'https://ark.cn-beijing.volces.com/api/plan/v3' },
    },
    credentials: { VOLC_ACCESS_KEY: 'AKLTmain', VOLC_SECRET_KEY: 'sk-secret-main' },
    providers: ['coding-p', 'agent-p'],
    fetchImpl: async url => {
      const action = new URL(url).searchParams.get('Action') ?? ''
      actions.push(action)
      return jsonResponse(action === 'GetAFPUsage' ? AGENT_BODY : CODING_BODY)
    },
  })
  const state = await service.getState(true)
  assert.deepEqual([...actions].sort(), ['GetAFPUsage', 'GetCodingPlanUsage'])
  assert.equal(Object.keys(state.snapshots).length, 2)

  const config = normalizeConfig({ providers: { 'coding-p': { mode: 'coding-plan' }, 'agent-p': { mode: 'coding-plan' } } })
  const codingKey = resolveProvider({ provider: 'coding-p', config, catalog: state.sources, endpointHint: state.endpointHints?.['coding-p'] }).key!
  const agentKey = resolveProvider({ provider: 'agent-p', config, catalog: state.sources, endpointHint: state.endpointHints?.['agent-p'] }).key!
  assert.notEqual(codingKey, agentKey)
  assert.deepEqual(state.snapshots[codingKey]?.windows.map(w => w.usedPercent), [15, 25, 35])
  assert.deepEqual(state.snapshots[agentKey]?.windows.map(w => w.usedPercent), [40, 30, 30])
})

test('volcengine pay-as-you-go /api/v3 and plain volces route still auto-select account balance', async () => {
  const urls: string[] = []
  const service = makeHost({
    piProfiles: { volces: { baseURL: 'https://ark.cn-beijing.volces.com/api/v3' } },
    credentials: { VOLC_ACCESS_KEY: 'AKLTmain', VOLC_SECRET_KEY: 'sk-secret-main' },
    providers: ['volces'],
    fetchImpl: async (url, init) => {
      urls.push(`${init.method ?? 'GET'} ${url}`)
      return jsonResponse({ Result: { AvailableBalance: 88.5, Currency: 'CNY' } })
    },
  })
  const state = await service.getState(true)
  assert.equal(urls.length, 1)
  assert.ok(urls[0]?.startsWith('GET https://billing.volcengineapi.com/'))
  assert.deepEqual(state.snapshots['volcengine:api']?.balances, [{ amount: 88.5, currency: 'CNY' }])
})

test('volcengine plan mode refuses to call HTTP without a complete AK/SK pair', async () => {
  let calls = 0
  const service = makeHost({
    piProfiles: { 'ark-plan': { baseURL: 'https://ark.cn-beijing.volces.com/api/coding/v3' } },
    credentials: { VOLC_ACCESS_KEY: 'AKLTmain' }, // SK missing
    providers: ['ark-plan'],
    fetchImpl: async () => { calls += 1; return jsonResponse(CODING_BODY) },
  })
  const state = await service.getState(true)
  assert.equal(calls, 0)
  assert.ok(Object.values(state.snapshots).some(s => s.error?.kind === 'config'))
  await assert.rejects(
    readUsage({ source: volcengine, mode: 'coding-plan', apiKey: 'AK', secret: '' }, { fetch: async () => { throw new Error('no') } }),
  )
})
