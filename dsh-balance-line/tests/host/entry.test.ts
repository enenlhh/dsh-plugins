import test from 'node:test'
import assert from 'node:assert/strict'

import { apply, createBalanceLine, inject, name, type PluginContextLike, type BalanceLineDeps } from '../../src/index.ts'
import type { FetchLike } from '../../src/host/read.ts'
import { TYPERT } from '../../src/host/typert.ts'
import type { VolatileLike } from '../../src/host/settings.ts'
import { snapshotBySource } from '../support/instance-keys.ts'
import { resolveProvider } from '../../src/shared/providers.ts'
import { normalizeConfig } from '../../src/shared/config.ts'

const BALANCE_BODY = { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '66.28' }] }

interface Timer {
  at: number
  every: number | undefined
  fn: () => void
  cancelled: boolean
}

/** A cordis-shaped context that records what the plugin asks the host for. */
function contextStub(options: { settings?: Record<string, unknown>; credentials?: Record<string, string> } = {}) {
  const provided = new Map<string, unknown>()
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const cleanups: Array<() => void> = []
  const timers: Timer[] = []
  let now = 0

  // The loader hands the plugin a live reference to its own entry config; other
  // namespaces are read from the entry the config editor addresses.
  const stored = options.settings?.['balance-line'] ?? {}
  const config: VolatileLike<unknown> = { get: () => stored }

  const ctx = {
    get(name: string) {
      if (name === 'credentials') {
        return {
          resolve: async (ref: string) => {
            const value = options.credentials?.[ref]
            return value === undefined ? undefined : { value, source: 'store' }
          },
          describe: async (ref: string) => ({ configured: options.credentials?.[ref] !== undefined, writable: true }),
        }
      }
      if (name === 'configEditor') {
        return {
          entries: () =>
            Object.entries(options.settings ?? {}).map(([id, entryConfig]) => ({
              options: { id },
              fiber: { config: entryConfig },
            })),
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
      const cleanup = callback()
      if (cleanup !== undefined) cleanups.push(cleanup)
    },
    provide(key: string, value: unknown) {
      provided.set(key, value)
    },
    timeout(fn: () => void, delay: number) {
      const timer: Timer = { at: now + delay, every: undefined, fn, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    interval(fn: () => void, delay: number) {
      const timer: Timer = { at: now + delay, every: delay, fn, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
  } as unknown as PluginContextLike

  return {
    ctx,
    /** The reference the loader would pass `apply` as its second argument. */
    config,
    provided,
    listeners,
    timers,
    dispose() { for (const cleanup of cleanups.toReversed()) cleanup() },
    /** The stub's clock source, so the plugin's timers and the store agree on "now". */
    time: () => now,
    emit(event: string, ...args: unknown[]) {
      for (const handler of listeners.get(event) ?? []) handler(...args)
    },
    async advance(ms: number) {
      const target = now + ms
      for (;;) {
        const due = timers
          .filter(timer => !timer.cancelled && timer.at <= target)
          .sort((a, b) => a.at - b.at)[0]
        if (due === undefined) break
        now = due.at
        if (due.every === undefined) due.cancelled = true
        else due.at += due.every
        due.fn()
        await new Promise<void>(resolve => setImmediate(resolve))
      }
      now = target
    },
  }
}

/**
 * The deps one test needs: the entry config the loader would pass `apply`, plus the
 * seams (fetch, clock, credential fallback) it overrides.
 */
function deps(host: ReturnType<typeof contextStub>, extra: Partial<BalanceLineDeps> = {}): BalanceLineDeps {
  return { config: host.config, now: host.time, credentialFallback: false, ...extra }
}

const CONFIGURED = {
  'balance-line': {
    providers: { 'deepseek-official': { mode: 'api', sourceId: 'deepseek' } },
  },
}

function fetchStub(): { fetch: FetchLike; urls: string[] } {
  const urls: string[] = []
  return {
    urls,
    fetch: async url => {
      urls.push(url)
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => BALANCE_BODY)())).buffer }
    },
  }
}

test('official OpenAI skips HTTP and credential access on startup, force, credential report, turn and interval refreshes', async () => {
  for (const scenario of [
    { provider: 'openai', providerConfig: {}, pluginConfig: {} },
    { provider: 'custom', providerConfig: { baseURL: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' }, pluginConfig: {} },
    { provider: 'custom', providerConfig: {}, pluginConfig: { providers: { custom: {
      mode: 'api', sourceId: 'sub2api', baseUrl: 'https://api.openai.com/v1', apiKeyRef: 'OPENAI_API_KEY',
    } } } },
    { provider: 'sub2api-openai', providerConfig: {}, pluginConfig: { providers: { 'sub2api-openai': { mode: 'auto', baseUrl: 'https://api.openai.com' } } } },
  ]) {
    const host = contextStub({ settings: {
      'balance-line': scenario.pluginConfig,
      'llm-pi-ai': { providers: { [scenario.provider]: scenario.providerConfig } },
    } })
    let credentialReads = 0
    const get = host.ctx.get.bind(host.ctx)
    host.ctx.get = name => name === 'llm' ? { listProviders: () => [{ id: scenario.provider }] }
      : name === 'credentials' ? {
        resolve: async () => { credentialReads++; return { value: 'fake-openai-key', source: 'store' } },
        describe: async () => { credentialReads++; return { configured: true, writable: true } },
      } : get(name)
    const http = fetchStub()
    const service = createBalanceLine(host.ctx, deps(host, { fetch: http.fetch }))
    try {
      for (const force of [false, true]) {
        const state = await service.getState(force)
        assert.deepEqual(state.snapshots, {}, scenario.provider)
        assert.equal(state.sources.find(source => source.id === 'openai')?.unavailable?.reason, 'openai-public-api')
        assert.equal(JSON.stringify(state).includes('fake-openai-key'), false)
      }
      assert.deepEqual(await service.describeCredentials(), { credentials: {} })
      host.emit('session/event', 'fake-session', { type: 'turn/end' })
      await host.advance(60 * 60 * 1_000)
      assert.deepEqual(http.urls, [], scenario.provider)
      assert.equal(credentialReads, 0, scenario.provider)
    } finally { host.dispose() }
  }
})

test('state exposes path hints without userinfo or query for providers recognized from their declared endpoint', async () => {
  const host = contextStub({
    settings: { 'llm-pi-ai': { providers: { 'custom-account': {
      baseURL: 'https://url-user:url-secret@api.deepseek.com/v1?key=url-token', apiKeyEnv: 'CUSTOM_KEY',
    } } } },
    credentials: { CUSTOM_KEY: 'custom-test-key' },
  })
  const get = host.ctx.get.bind(host.ctx)
  host.ctx.get = name => name === 'llm' ? { listProviders: () => [{ id: 'custom-account' }] } : get(name)
  const service = createBalanceLine(host.ctx, deps(host, { fetch: fetchStub().fetch }))

  const state = await service.getState(false)
  const wire = JSON.parse(JSON.stringify(state)) as Record<string, unknown>

  assert.deepEqual(wire.endpointHints, { 'custom-account': 'https://api.deepseek.com/v1' })
  assert.deepEqual(snapshotBySource(state.snapshots, 'deepseek', 'api')?.balances, [{ amount: 66.28, currency: 'CNY' }])
  for (const secret of ['url-secret', 'url-token', 'custom-test-key']) assert.equal(JSON.stringify(wire).includes(secret), false)
})

test('Sub2API discovery and source overrides reuse the provider endpoint and key through RPC', async () => {
  for (const provider of ['sub2api-kimi', 'sub2api-glm', 'my-kimi']) {
    const host = contextStub({
      settings: {
        'balance-line': provider === 'my-kimi' ? { providers: { [provider]: { sourceId: 'sub2api' } } } : {},
        'llm-pi-ai': { providers: { [provider]: {
          name: 'kimi', baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY',
        } } },
      },
      credentials: { RELAY_KEY: 'fake-relay-key' },
    })
    const get = host.ctx.get.bind(host.ctx)
    host.ctx.get = name => name === 'llm' ? { listProviders: () => [{ id: provider }] } : get(name)
    const requests: Array<{ url: string; authorization: string | undefined }> = []
    const service = createBalanceLine(host.ctx, deps(host, { fetch: async (url, init) => {
      requests.push({ url, authorization: init.headers.authorization })
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance: 12.5 }))())).buffer }
    } }))
    try {
      const state = await service.getState(false)
      assert.deepEqual(requests, [{ url: 'https://relay.example/v1/usage', authorization: 'Bearer fake-relay-key' }], provider)
      assert.deepEqual(snapshotBySource(state.snapshots, 'sub2api', 'api')?.balances, [{ amount: 12.5, currency: 'USD' }])
      assert.deepEqual(state.endpointHints, { [provider]: 'https://relay.example/v1' })
      assert.equal(state.snapshots['kimi:api'], undefined)
      assert.equal(state.snapshots['zai:coding-plan'], undefined)
      const report = await service.describeCredentials()
      assert.deepEqual(Object.values(report.credentials).map(item => item.ref), ['RELAY_KEY'])
    } finally {
      host.dispose()
    }
  }
})

test('gateways on different origins each own their endpoint and credential without merging', async () => {
  const settings = {
    order: ['relay', 'trusted'],
    providers: { relay: { sourceId: 'sub2api', mode: 'api' }, trusted: { sourceId: 'sub2api', mode: 'api' } },
  }
  const host = contextStub({ settings: {
    'balance-line': settings,
    'llm-pi-ai': { providers: {
      trusted: { baseURL: 'https://trusted.example/v1', apiKeyEnv: 'TRUSTED_KEY' },
      relay: { baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY' },
    } },
  }, credentials: { TRUSTED_KEY: 'fake-trusted-key', RELAY_KEY: 'fake-relay-key' } })
  const requests: Array<{ url: string; authorization: string | undefined }> = []
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async (url, init) => {
    requests.push({ url, authorization: init.headers.authorization })
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance: 10 }))())).buffer }
  } }))
  try {
    await service.getState(true)
    assert.deepEqual(requests, [
      { url: 'https://relay.example/v1/usage', authorization: 'Bearer fake-relay-key' },
      { url: 'https://trusted.example/v1/usage', authorization: 'Bearer fake-trusted-key' },
    ])
    assert.equal(Object.keys((await service.describeCredentials()).credentials).length, 2)
    settings.order = ['trusted', 'relay']
    host.emit('loader/volatile-update')
    await service.getState(true)
    // Changing display order never swaps which key/endpoint belongs to which target.
    const report = await service.describeCredentials()
    assert.equal(Object.values(report.credentials).filter(item => item.ref === 'RELAY_KEY').length, 1)
    assert.equal(Object.values(report.credentials).filter(item => item.ref === 'TRUSTED_KEY').length, 1)
  } finally {
    host.dispose()
  }
})

test('a custom-origin owner with a missing key cannot borrow another provider or source default', async () => {
  for (const sourceId of ['sub2api', 'deepseek']) {
    for (const declaredRef of ['MISSING_OWNER_KEY', undefined]) {
      const host = contextStub({ settings: {
        'balance-line': { order: ['owner', 'other'], providers: {
          owner: { sourceId, mode: 'api' }, other: { sourceId, mode: 'api' },
        } },
        'llm-deepseek': { apiKeyEnv: 'DEEPSEEK_NAMESPACE_KEY' },
        'llm-pi-ai': { providers: {
          other: { baseURL: 'https://other.example/v1', apiKeyEnv: 'OTHER_KEY' },
          owner: { baseURL: 'https://owner.example/v1', ...(declaredRef === undefined ? {} : { apiKeyEnv: declaredRef }) },
        } },
      }, credentials: { OTHER_KEY: 'fake-other-key', SUB2API_API_KEY: 'fake-default-key', DEEPSEEK_API_KEY: 'fake-default-key', DEEPSEEK_NAMESPACE_KEY: 'fake-namespace-key' } })
      const { fetch, urls } = fetchStub()
      const service = createBalanceLine(host.ctx, deps(host, { fetch }))
      try {
        const state = await service.getState(true)
        // No request ever goes to the missing-key owner's origin, and none carries another owner's key.
        assert.deepEqual(urls.filter(url => url.startsWith('https://owner.example/')), [])
        const expectedUrl = sourceId === 'sub2api' ? 'https://other.example/v1/usage' : 'https://other.example/user/balance'
        assert.deepEqual(urls, [expectedUrl], `${sourceId}: ${declaredRef ?? 'no owner ref'}`)
        const report = await service.describeCredentials()
        const unconfigured = Object.values(report.credentials).filter(item => item.configured === false)
        assert.equal(unconfigured.length, 1, 'only the missing-key owner target is unconfigured')
        assert.ok(Object.values(state.snapshots).some(item => item.error?.kind === 'config'))
      } finally {
        host.dispose()
      }
    }
  }
})

test('automatic credentials require an independently known matching origin, including when a query address is pinned', async () => {
  for (const [baseURL, apiKeyRef, expected] of [
    [undefined, undefined, undefined],
    ['broken', undefined, undefined],
    ['https://api.deepseek.com/v1', undefined, undefined],
    ['https://custom.example/v1', undefined, 'OWNER_KEY'],
    [undefined, 'BOUND_KEY', 'BOUND_KEY'],
  ] as const) {
    const host = contextStub({ settings: {
      'balance-line': { providers: { deepseek: { mode: 'api', baseUrl: 'https://custom.example', apiKeyRef } } },
      'llm-pi-ai': { providers: { deepseek: { baseURL, apiKeyEnv: 'OWNER_KEY' } } },
    }, credentials: { OWNER_KEY: 'mock-owner', BOUND_KEY: 'mock-bound', DEEPSEEK_API_KEY: 'mock-default' } })
    const headers: string[] = []
    const service = createBalanceLine(host.ctx, deps(host, { fetch: async (_url, init) => {
      headers.push(init.headers.authorization!)
      return new Response(JSON.stringify(BALANCE_BODY))
    } }))
    const state = await service.getState(false)
    const description = Object.values((await service.describeCredentials()).credentials)[0]!
    assert.deepEqual(headers, expected ? [expected === 'OWNER_KEY' ? 'Bearer mock-owner' : 'Bearer mock-bound'] : [])
    assert.equal(description.ref, expected)
    assert.equal(description.configured, Boolean(expected))
    assert.equal(Object.values(state.snapshots)[0]?.error?.kind, expected ? undefined : 'config')
    host.dispose()
  }
})

test('native DeepSeek and pi-ai account identity is independent of route order and shared only for the same credential', async () => {
  for (const order of [['deepseek-official', 'other'], ['other', 'deepseek-official']]) {
    for (const otherRef of ['DEEPSEEK_API_KEY', 'TEAM_KEY']) {
      const settings = { order, providers: { 'deepseek-official': {}, other: {} } }
      const host = contextStub({ settings: {
        'balance-line': settings,
        'llm-deepseek-api-key': { apiKeyEnv: 'TEAM_KEY' },
        'llm-pi-ai': { providers: { other: { baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: otherRef } } },
      }, credentials: { TEAM_KEY: 'mock-team', DEEPSEEK_API_KEY: 'mock-personal' } })
      const headers: string[] = []
      const service = createBalanceLine(host.ctx, deps(host, { fetch: async (_url, init) => {
        headers.push(init.headers.authorization!)
        const total_balance = init.headers.authorization === 'Bearer mock-team' ? 20 : 70
        return new Response(JSON.stringify({ balance_infos: [{ currency: 'CNY', total_balance }] }))
      } }))
      const state = await service.getState(false)
      const report = await service.describeCredentials()
      assert.equal(headers.length, otherRef === 'TEAM_KEY' ? 1 : 2)
      for (const provider of order) {
        const key = resolveProvider({ provider, config: normalizeConfig(settings), catalog: state.sources,
          endpointHint: state.endpointHints?.[provider], ownerKeyEnv: state.keyEnvs?.[provider] }).key!
        const expected = provider === 'other' ? otherRef : 'TEAM_KEY'
        assert.equal(state.keyEnvs?.[provider], expected)
        assert.equal(report.credentials[key]?.ref, expected)
        assert.equal(state.snapshots[key]?.balances[0]?.amount, expected === 'TEAM_KEY' ? 20 : 70)
      }
      assert.doesNotMatch(JSON.stringify(state), /mock-team|mock-personal/)
      host.dispose()
    }
  }
})

test('explicit provider credential refs remain valid at custom origins', async () => {
  const host = contextStub({ settings: { 'balance-line': {
    providers: { deepseek: { mode: 'api', baseUrl: 'https://custom.example', apiKeyRef: 'EXPLICIT_KEY' } },
  } }, credentials: { EXPLICIT_KEY: 'fake-explicit-key', DEEPSEEK_API_KEY: 'fake-default-key' } })
  const requests: Array<{ url: string; authorization: string | undefined }> = []
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async (url, init) => {
    requests.push({ url, authorization: init.headers.authorization })
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => BALANCE_BODY)())).buffer }
  } }))
  try {
    await service.getState(true)
    assert.deepEqual(requests, [{ url: 'https://custom.example/user/balance', authorization: 'Bearer fake-explicit-key' }])
    assert.deepEqual(Object.values((await service.describeCredentials()).credentials).map(item => item.ref), ['EXPLICIT_KEY'])
  } finally {
    host.dispose()
  }
})

test('official defaults work without an owner ref but do not replace a missing declared owner ref', async () => {
  for (const declared of [false, true]) {
    const host = contextStub({ settings: {
      'balance-line': { providers: { 'deepseek-official': { mode: 'api' } } },
      ...(declared ? { 'llm-pi-ai': { providers: { 'deepseek-official': { baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'MISSING_OWNER_KEY' } } } } : {}),
    }, credentials: { DEEPSEEK_API_KEY: 'fake-default-key' } })
    const { fetch, urls } = fetchStub()
    const service = createBalanceLine(host.ctx, deps(host, { fetch }))
    try {
      const state = await service.getState(true)
      assert.deepEqual(urls, declared ? [] : ['https://api.deepseek.com/user/balance'])
      assert.equal(snapshotBySource(state.snapshots, 'deepseek', 'api')?.error?.kind, declared ? 'config' : undefined)
    } finally {
      host.dispose()
    }
  }
})

test('disposing the plugin aborts its pending HTTP request', async () => {
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'fake-key' } })
  let signal: AbortSignal | undefined
  let release: (() => void) | undefined
  const response = new Promise<void>(resolve => { release = resolve })
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async (_url, init) => {
    signal = init.signal
    await response
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => BALANCE_BODY)())).buffer }
  } }))
  const pending = service.getState(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  host.dispose()
  release?.()
  const state = await pending
  assert.equal(signal?.aborted, true)
  assert.deepEqual(state.snapshots, {})
})

test('disposing the plugin prevents mirror requests after a late HTTP failure', async () => {
  const host = contextStub({ settings: { 'balance-line': { providers: { 'glm-coding': {} } } }, credentials: { ZAI_API_KEY: 'fake-key' } })
  let release: (() => void) | undefined
  const response = new Promise<void>(resolve => { release = resolve })
  const urls: string[] = []
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async url => {
    urls.push(url)
    if (urls.length === 1) await response
    return { ok: false, status: 401, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({}))())).buffer }
  } }))
  const pending = service.getState(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  host.dispose()
  release?.()
  await pending
  assert.deepEqual(urls, ['https://open.bigmodel.cn/api/monitor/usage/quota/limit'])
})

test('a malformed balance response keeps the last successful reading and exposes a parse failure', async () => {
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  let malformed = false
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => malformed
      ? { balance_infos: [{ currency: 'CNY', total_balance: 'bad' }] }
      : BALANCE_BODY)())).buffer }),
  }))
  await service.getState(false)
  malformed = true
  const state = await service.getState(true)

  assert.deepEqual(state.snapshots['deepseek:api']?.balances, [{ amount: 66.28, currency: 'CNY' }])
  assert.equal(state.snapshots['deepseek:api']?.stale, true)
  assert.equal(state.snapshots['deepseek:api']?.error?.kind, 'parse')
})

test('rotating a credential at the same ref refreshes the effective account identity', async () => {
  const credentials = { DEEPSEEK_API_KEY: 'first-test-key' }
  const host = contextStub({ settings: CONFIGURED, credentials })
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async (_url, init) => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance_infos: [{
      currency: 'CNY', total_balance: init.headers.authorization === 'Bearer first-test-key' ? '11' : '22',
    }] }))())).buffer }),
  }))
  await service.getState(false)
  credentials.DEEPSEEK_API_KEY = 'second-test-key'
  const state = await service.getState(false)

  assert.deepEqual(state.snapshots['deepseek:api']?.balances, [{ amount: 22, currency: 'CNY' }])
  assert.equal(JSON.stringify(state).includes('second-test-key'), false)
})

test('a lookup started before an ABA configuration edit is resolved again before querying', async () => {
  const settings = { providers: { deepseek: { mode: 'api', apiKeyRef: 'FIRST_KEY' } } }
  const host = contextStub({ settings: { 'balance-line': settings } })
  const get = host.ctx.get.bind(host.ctx)
  let release: (() => void) | undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  let lookups = 0
  host.ctx.get = name => name === 'credentials' ? {
    resolve: async () => {
      const first = ++lookups === 1
      if (first) await gate
      return { value: first ? 'old-test-key' : 'new-test-key', source: 'store' }
    },
    describe: async () => ({ configured: true, writable: true }),
  } : get(name)
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async (_url, init) => ({
    ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance_infos: [{ currency: 'CNY',
      total_balance: init.headers.authorization === 'Bearer old-test-key' ? '11' : '22' }] }))())).buffer,
  }) }))

  const pending = service.getState(false)
  await new Promise<void>(resolve => setImmediate(resolve))
  settings.providers.deepseek.apiKeyRef = 'SECOND_KEY'
  host.emit('loader/volatile-update')
  settings.providers.deepseek.apiKeyRef = 'FIRST_KEY'
  host.emit('loader/volatile-update')
  release?.()
  const state = await pending

  assert.equal(lookups, 2)
  assert.deepEqual(snapshotBySource(state.snapshots, 'deepseek', 'api')?.balances, [{ amount: 22, currency: 'CNY' }])
  assert.equal(Object.values(state.snapshots).filter(item => item.sourceId === 'deepseek' && item.mode === 'api').length, 1, 'stale instance snapshot must not linger')
})

test('changing the DSH-declared credential ref invalidates an in-flight account request', async () => {
  const declared = { apiKeyEnv: 'FIRST_KEY' }
  const host = contextStub({ settings: { ...CONFIGURED, 'llm-deepseek': declared },
    credentials: { FIRST_KEY: 'first-test-key', SECOND_KEY: 'second-test-key' } })
  let release: (() => void) | undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async (_url, init) => {
    const first = init.headers.authorization === 'Bearer first-test-key'
    if (first) await gate
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance_infos: [{ currency: 'CNY', total_balance: first ? '11' : '22' }] }))())).buffer }
  } }))

  const pending = service.getState(false)
  await new Promise<void>(resolve => setImmediate(resolve))
  declared.apiKeyEnv = 'SECOND_KEY'
  host.emit('loader/volatile-update')
  release?.()
  const state = await pending

  const provider = 'deepseek-official'
  assert.equal(state.keyEnvs?.[provider], 'SECOND_KEY')
  const key = resolveProvider({ provider, catalog: state.sources, config: normalizeConfig(CONFIGURED['balance-line']),
    ownerKeyEnv: state.keyEnvs?.[provider] }).key!
  assert.deepEqual(Object.keys(state.snapshots), [key])
  assert.deepEqual(state.snapshots[key]?.balances, [{ amount: 22, currency: 'CNY' }])
})

test('disposing the plugin prevents a superseded response from starting another account request', async () => {
  const settings = { providers: { deepseek: { mode: 'api', baseUrl: 'https://first.example', apiKeyRef: 'DEEPSEEK_API_KEY' } } }
  const host = contextStub({ settings: { 'balance-line': settings }, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  let release: (() => void) | undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  const urls: string[] = []
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async url => {
    urls.push(url)
    if (url.startsWith('https://first.example/')) await gate
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => BALANCE_BODY)())).buffer }
  } }))

  const pending = service.getState(false)
  await new Promise<void>(resolve => setImmediate(resolve))
  settings.providers.deepseek.baseUrl = 'https://second.example'
  host.emit('loader/volatile-update')
  host.dispose()
  release?.()
  const state = await pending

  assert.deepEqual(urls, ['https://first.example/user/balance'])
  assert.deepEqual(state.snapshots, {})
})

test('deleting the last live provider stops polling its retained configuration', async () => {
  let providers = ['deepseek-official']
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  const get = host.ctx.get.bind(host.ctx)
  host.ctx.get = name => name === 'llm' ? { listProviders: () => providers.map(id => ({ id })) } : get(name)
  const { fetch, urls } = fetchStub()
  const service = createBalanceLine(host.ctx, deps(host, { fetch }))
  await service.getState(false)

  providers = []
  host.emit('loader/volatile-update')
  await host.advance(300_000)
  const state = await service.getState(false)

  assert.equal(urls.length, 1)
  assert.deepEqual(state.snapshots, {})
})

test('provider error details cannot echo the resolved key across RPC', async () => {
  const key = 'echoed-test-secret'
  const host = contextStub({ settings: { 'balance-line': { providers: { zai: { mode: 'coding-plan' } } } },
    credentials: { ZAI_API_KEY: key } })
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async () => ({
    ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ success: false, code: 1000, msg: `Rejected Authorization: Bearer ${key}` }))())).buffer,
  }) }))

  const state = await service.getState(false)

  assert.equal(state.snapshots['zai:coding-plan']?.error?.kind, 'auth')
  assert.equal(JSON.stringify(state).includes(key), false)
  assert.match(state.snapshots['zai:coding-plan']?.error?.detail ?? '', /Rejected Authorization/)
})

test('the plugin declares its cordis identity', () => {
  assert.equal(name, 'balance-line')
  assert.ok(inject.includes('std:timer'), 'the refresh timers come from the cordis timer plugin')
})

test('applying the plugin provides the service under the name the gateway resolves', () => {
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  const { fetch } = fetchStub()

  const service = createBalanceLine(host.ctx, deps(host, { fetch }))

  assert.equal(host.provided.get('balanceLine'), service)

  // Mirrors dsh-api-gateway's readBinding: `service` is the service OBJECT, and a
  // string there fails every dispatch with gateway/binding-invalid.
  const binding = (service as unknown as { typertRemote?: { service: unknown; serviceKey: string; namespace: string } })
    .typertRemote
  assert.equal(binding?.service, service)
  assert.equal(binding?.serviceKey, 'balanceLine')
  assert.equal(binding?.namespace, 'balanceLine')
  assert.equal(Object.keys(service).includes('typertRemote'), false, 'the binding is hidden from enumeration')
})

test('getState reads the configured model and returns its balance', async () => {
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  const { fetch, urls } = fetchStub()

  const service = createBalanceLine(host.ctx, deps(host, { fetch }))
  const state = await service.getState(false)

  assert.deepEqual(urls, ['https://api.deepseek.com/user/balance'])
  assert.deepEqual(state.snapshots['deepseek:api']?.balances, [{ amount: 66.28, currency: 'CNY' }])
  assert.equal(state.sources.length, 13)
  assert.equal(state.sources.find(source => source.id === 'openai')?.unavailable?.reason, 'openai-public-api')
})

test('getState auto-detects an OpenRouter route and reads credits off the origin plus /api/v1', async () => {
  // Regression: the host hands adapters only originOf(endpoint) (`https://openrouter.ai` for the
  // DSH route `https://openrouter.ai/api/v1`); the first adapter version built
  // `https://openrouter.ai/v1/credits` from that and the status line showed HTTP 404.
  const host = contextStub({
    settings: {
      'balance-line': { providers: { openrouter: { mode: 'auto' } } },
      'llm-pi-ai': { providers: { openrouter: { baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' } } },
    },
    credentials: { OPENROUTER_API_KEY: 'sk-or-test' },
  })
  const urls: string[] = []
  const fetch: FetchLike = async url => {
    urls.push(url)
    const body = JSON.stringify(url.endsWith('/api/v1/key')
      ? { data: { creator_user_id: 'private-user-id', workspace_id: 'private-workspace', free_model_daily_requests: { used: 14, limit: 1000, remaining: 986 } } }
      : { data: { total_credits: 20, total_usage: 15.5 } })
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer }
  }

  const service = createBalanceLine(host.ctx, deps(host, { fetch }))
  const state = await service.getState(false)

  assert.deepEqual(urls, ['https://openrouter.ai/api/v1/credits', 'https://openrouter.ai/api/v1/key'])
  assert.deepEqual(state.snapshots['openrouter:api']?.balances, [{ amount: 4.5, currency: 'USD' }])
  assert.deepEqual(state.snapshots['openrouter:api']?.windows, [
    { id: 'free-day', usedPercent: 1.4, used: 14, limit: 1000, resetsAt: 86_400_000 },
  ])
  assert.equal(JSON.stringify(state).includes('private-user-id'), false)
  assert.equal(JSON.stringify(state).includes('private-workspace'), false)
  assert.equal(state.sources.find(source => source.id === 'openrouter')?.unavailable, undefined)
  host.dispose()
})

const OPENCODE_BODY = {
  usage: {
    rolling: { status: 'ok', percent: 12.5, resetsAt: '2026-09-21T10:08:43.658Z' },
    weekly: { status: 'ok', percent: 6, resetsAt: '2026-09-28T00:00:00.658Z' },
    monthly: { status: 'ok', percent: 2, resetsAt: '2026-10-21T03:42:07.658Z' },
  },
}

test('both OpenCode Go routes share one target, one request and one 5h/7d/30d reading', async () => {
  const host = contextStub({
    settings: { 'balance-line': { providers: { 'opencode-go': {}, 'opencode-go-deepseek': {} } } },
    credentials: { OPENCODE_GO_API_KEY: 'sk-go' },
  })
  const urls: string[] = []
  const fetch: FetchLike = async url => {
    urls.push(url)
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => OPENCODE_BODY)())).buffer }
  }

  const service = createBalanceLine(host.ctx, deps(host, { fetch }))
  const state = await service.getState(false)

  assert.deepEqual(urls, ['https://opencode.ai/zen/go/v1/usage'])
  assert.deepEqual(state.snapshots['opencode:coding-plan']?.windows.map(window => window.id), ['5h', '7d', '30d'])
  assert.equal(state.snapshots['opencode:coding-plan']?.windows[0]?.usedPercent, 12.5)
})

test('a model nobody configured produces no poll target at all', async () => {
  const host = contextStub({ settings: {}, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  const { fetch, urls } = fetchStub()

  const service = createBalanceLine(host.ctx, deps(host, { fetch }))
  const state = await service.getState(false)

  assert.deepEqual(urls, [])
  assert.deepEqual(state.snapshots, {})
})

test('a missing credential is reported as a configuration problem, not a fake balance', async () => {
  const host = contextStub({ settings: CONFIGURED })
  const { fetch, urls } = fetchStub()

  const service = createBalanceLine(host.ctx, deps(host, { fetch }))
  const state = await service.getState(false)

  assert.deepEqual(urls, [])
  assert.equal(state.snapshots['deepseek:api']?.error?.kind, 'config')
})

test('describeCredentials reports status for every configured target without a secret', async () => {
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  const service = createBalanceLine(host.ctx, deps(host, { fetch: fetchStub().fetch }))

  const report = await service.describeCredentials()

  assert.deepEqual(Object.keys(report.credentials), ['deepseek:api'])
  const description = report.credentials['deepseek:api']
  assert.equal(description?.configured, true)
  assert.equal(description?.ref, 'DEEPSEEK_API_KEY')
  assert.equal(JSON.stringify(report).includes('sk-test'), false)
})

test('the provider-configured apiKeyEnv is probed before the built-in ref', async () => {
  const host = contextStub({
    settings: { ...CONFIGURED, 'llm-deepseek': { apiKeyEnv: 'TEAM_KEY' } },
    credentials: { TEAM_KEY: 'sk-team', DEEPSEEK_API_KEY: 'sk-personal' },
  })
  const service = createBalanceLine(host.ctx, deps(host, { fetch: fetchStub().fetch }))

  const report = await service.describeCredentials()

  const key = resolveProvider({ provider: 'deepseek-official', config: normalizeConfig(CONFIGURED['balance-line']),
    catalog: (await service.getState()).sources, ownerKeyEnv: 'TEAM_KEY' }).key!
  assert.equal(report.credentials[key]?.ref, 'TEAM_KEY')
})

test('a finished turn schedules a refresh, and the idle timer keeps polling', async () => {
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  const { fetch, urls } = fetchStub()

  createBalanceLine(host.ctx, deps(host, { fetch }))

  host.emit('session/event', { id: 's1' }, { type: 'turn/end' })
  host.emit('session/event', { id: 's1' }, { type: 'tool/call' })
  assert.equal(urls.length, 0, 'the refresh waits for the provider to settle')

  await host.advance(2000)
  assert.equal(urls.length, 1)

  await host.advance(5 * 60_000)
  assert.equal(urls.length, 2, 'the idle timer keeps the reading fresh')
})

test('apply() takes the loader config reference as its second argument', () => {
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })

  assert.doesNotThrow(() => {
    apply(host.ctx, host.config)
  })
  assert.ok(host.provided.get('balanceLine') !== undefined)
})

test('a provider that declares a base URL is polled at that host', async () => {
  const host = contextStub({
    settings: {
      'balance-line': { providers: { 'zai-coding': { mode: 'coding-plan' } } },
      // Exactly how a DSH provider profile declares its API base.
      'llm-pi-ai': { providers: { 'zai-coding': { apiKeyEnv: 'ZAI_KEY', baseURL: 'https://api.z.ai/api/paas/v4' } } },
    },
    credentials: { ZAI_KEY: 'sk-zai' },
  })
  const urls: string[] = []
  const fetch: FetchLike = async url => {
    urls.push(url)
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({
        success: true,
        data: {
          limits: [
            { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 42 },
            { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 18 },
          ],
        },
      }))())).buffer,
    }
  }

  const service = createBalanceLine(host.ctx, deps(host, { fetch }))
  const state = await service.getState(false)

  assert.deepEqual(urls, ['https://api.z.ai/api/monitor/usage/quota/limit'])
  assert.deepEqual(snapshotBySource(state.snapshots, 'zai', 'coding-plan')?.windows.map(window => window.id), ['5h', '7d'])
})

test('a provider credential override selects the requested account for readings and descriptions', async () => {
  const host = contextStub({
    settings: { 'balance-line': { providers: { deepseek: { mode: 'api', apiKeyRef: 'TEAM_KEY' } } } },
    credentials: { TEAM_KEY: 'team-test-key', DEEPSEEK_API_KEY: 'default-test-key' },
  })
  const headers: string[] = []
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async (_url, init) => {
      headers.push(init.headers.authorization ?? '')
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => BALANCE_BODY)())).buffer }
    },
  }))

  await service.getState(false)
  const report = await service.describeCredentials()

  assert.deepEqual(headers, ['Bearer team-test-key'])
  assert.deepEqual(Object.values(report.credentials).map(item => item.ref), ['TEAM_KEY'])
  assert.equal(JSON.stringify(report).includes('team-test-key'), false)
})

test('pinning a provider endpoint does not send its key to a regional mirror', async () => {
  const host = contextStub({
    settings: { 'balance-line': { providers: { zai: { mode: 'coding-plan', baseUrl: 'https://api.z.ai' } } } },
    credentials: { ZAI_API_KEY: 'region-test-key' },
  })
  const urls: string[] = []
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async url => {
      urls.push(url)
      return { ok: false, status: 401, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({}))())).buffer }
    },
  }))

  const state = await service.getState(false)

  assert.deepEqual(urls, ['https://api.z.ai/api/monitor/usage/quota/limit'])
  assert.equal(state.snapshots['zai:coding-plan']?.error?.kind, 'auth')
})

test('explicit provider account settings drive balance requests', async () => {
  const host = contextStub({
    settings: { 'balance-line': {
      providers: { deepseek: { mode: 'api', baseUrl: 'https://team.example', apiKeyRef: 'TEAM_KEY' } },
    } },
    credentials: { TEAM_KEY: 'team-test-key' },
  })
  const requests: Array<{ url: string; authorization: string | undefined }> = []
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async (url, init) => {
      requests.push({ url, authorization: init.headers.authorization })
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => BALANCE_BODY)())).buffer }
    },
  }))

  await service.getState(false)

  assert.deepEqual(requests, [{ url: 'https://team.example/user/balance', authorization: 'Bearer team-test-key' }])
})

test('changing the provider endpoint does not reuse the previous account reading', async () => {
  const settings = { providers: { deepseek: { mode: 'api', baseUrl: 'https://first.example', apiKeyRef: 'DEEPSEEK_API_KEY' } } }
  const host = contextStub({ settings: { 'balance-line': settings }, credentials: { DEEPSEEK_API_KEY: 'account-test-key' } })
  const urls: string[] = []
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async url => {
      urls.push(url)
      const total_balance = url.startsWith('https://first.example/') ? '11' : '22'
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance_infos: [{ currency: 'CNY', total_balance }] }))())).buffer }
    },
  }))

  await service.getState(false)
  settings.providers.deepseek.baseUrl = 'https://second.example'
  host.emit('loader/volatile-update')
  const state = await service.getState(false)

  assert.deepEqual(snapshotBySource(state.snapshots, 'deepseek', 'api')?.balances, [{ amount: 22, currency: 'CNY' }])
  assert.equal(Object.values(state.snapshots).length, 1, 'the previous origin reading is dropped, not mixed in')
  assert.deepEqual(urls, ['https://first.example/user/balance', 'https://second.example/user/balance'])
  assert.equal(JSON.stringify(state).includes('account-test-key'), false)
})

test('a late response from the previous endpoint cannot replace the new account reading', async () => {
  const settings = { providers: { deepseek: { mode: 'api', baseUrl: 'https://first.example', apiKeyRef: 'DEEPSEEK_API_KEY' } } }
  const host = contextStub({ settings: { 'balance-line': settings }, credentials: { DEEPSEEK_API_KEY: 'account-test-key' } })
  let release: (() => void) | undefined
  const firstResponse = new Promise<void>(resolve => { release = resolve })
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async url => {
      const first = url.startsWith('https://first.example/')
      if (first) await firstResponse
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance_infos: [{ currency: 'CNY', total_balance: first ? '11' : '22' }] }))())).buffer }
    },
  }))

  const pending = service.getState(false)
  await new Promise<void>(resolve => setImmediate(resolve))
  settings.providers.deepseek.baseUrl = 'https://second.example'
  host.emit('loader/volatile-update')
  await service.getState(true)
  release?.()
  const state = await pending

  assert.deepEqual(snapshotBySource(state.snapshots, 'deepseek', 'api')?.balances, [{ amount: 22, currency: 'CNY' }])
  const after = (await service.getState(false)).snapshots
  assert.deepEqual(snapshotBySource(after, 'deepseek', 'api')?.balances, [{ amount: 22, currency: 'CNY' }])
  assert.equal(Object.values(after).some(item => item.balances[0]?.amount === 11), false)
})

test('returning to an earlier endpoint still rejects its older in-flight response', async () => {
  const settings = { providers: { deepseek: { mode: 'api', baseUrl: 'https://first.example', apiKeyRef: 'DEEPSEEK_API_KEY' } } }
  const host = contextStub({ settings: { 'balance-line': settings }, credentials: { DEEPSEEK_API_KEY: 'account-test-key' } })
  let release: (() => void) | undefined
  const firstResponse = new Promise<void>(resolve => { release = resolve })
  let firstRequests = 0
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async url => {
      const first = url.startsWith('https://first.example/')
      let amount = '22'
      if (first) {
        firstRequests++
        amount = firstRequests === 1 ? '11' : '33'
        if (firstRequests === 1) await firstResponse
      }
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance_infos: [{ currency: 'CNY', total_balance: amount }] }))())).buffer }
    },
  }))

  const pending = service.getState(false)
  await new Promise<void>(resolve => setImmediate(resolve))
  settings.providers.deepseek.baseUrl = 'https://second.example'
  host.emit('loader/volatile-update')
  await service.getState(true)
  settings.providers.deepseek.baseUrl = 'https://first.example'
  host.emit('loader/volatile-update')
  await service.getState(true)
  release?.()
  const state = await pending

  assert.deepEqual(snapshotBySource(state.snapshots, 'deepseek', 'api')?.balances, [{ amount: 33, currency: 'CNY' }])
  assert.equal(Object.values(state.snapshots).some(item => item.balances[0]?.amount === 11), false)
})

test('polling state preserves the host idle cadence while explicit refresh remains immediate', async () => {
  const host = contextStub({ settings: CONFIGURED, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  const { fetch, urls } = fetchStub()
  const service = createBalanceLine(host.ctx, deps(host, { fetch }))

  await service.getState(false)
  await host.advance(60_000)
  await service.getState(false)
  assert.equal(urls.length, 1, 'a browser state poll does not become an idle API refresh')

  await host.advance(240_000)
  await service.getState(false)
  assert.equal(urls.length, 2, 'the host refreshes at the configured five-minute cadence')

  await service.getState(true)
  assert.equal(urls.length, 3, 'an explicit refresh can bypass the successful minimum interval')
})

test('editing the idle interval reschedules the running host timer', async () => {
  const settings = { ...CONFIGURED['balance-line'], refresh: { intervalMinutes: 5 } }
  const host = contextStub({ settings: { 'balance-line': settings }, credentials: { DEEPSEEK_API_KEY: 'sk-test' } })
  const { fetch, urls } = fetchStub()
  const service = createBalanceLine(host.ctx, deps(host, { fetch }))
  await service.getState(false)

  settings.refresh.intervalMinutes = 1
  host.emit('loader/volatile-update')
  await host.advance(59_999)
  assert.equal(urls.length, 1)
  await host.advance(1)
  assert.equal(urls.length, 2, 'the new one-minute interval is effective without remounting')
})

test('a configuration edit invalidates an in-flight response before the next browser poll', async () => {
  const settings = { providers: { deepseek: { mode: 'api', baseUrl: 'https://first.example', apiKeyRef: 'DEEPSEEK_API_KEY' } } }
  const host = contextStub({ settings: { 'balance-line': settings }, credentials: { DEEPSEEK_API_KEY: 'account-test-key' } })
  let release: (() => void) | undefined
  const firstResponse = new Promise<void>(resolve => { release = resolve })
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async url => {
      const first = url.startsWith('https://first.example/')
      if (first) await firstResponse
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance_infos: [{ currency: 'CNY', total_balance: first ? '11' : '22' }] }))())).buffer }
    },
  }))

  const pending = service.getState(false)
  await new Promise<void>(resolve => setImmediate(resolve))
  settings.providers.deepseek.baseUrl = 'https://second.example'
  host.emit('loader/volatile-update')
  release?.()
  await pending
  const state = await service.getState(false)

  assert.deepEqual(snapshotBySource(state.snapshots, 'deepseek', 'api')?.balances, [{ amount: 22, currency: 'CNY' }])
  assert.equal(Object.values(state.snapshots).some(item => item.balances[0]?.amount === 11), false)
})

test('a delayed credential lookup cannot restore the previous provider configuration', async () => {
  const settings = { providers: { deepseek: { mode: 'api', apiKeyRef: 'FIRST_KEY' } } }
  const host = contextStub({ settings: { 'balance-line': settings } })
  const get = host.ctx.get.bind(host.ctx)
  let release: (() => void) | undefined
  const lookup = new Promise<void>(resolve => { release = resolve })
  host.ctx.get = name => name === 'credentials' ? {
    resolve: async (ref: string) => {
      if (ref === 'FIRST_KEY') await lookup
      return { value: ref === 'FIRST_KEY' ? 'first-test-key' : 'second-test-key', source: 'store' }
    },
    describe: async () => ({ configured: true, writable: true }),
  } : get(name)
  const service = createBalanceLine(host.ctx, deps(host, {
    fetch: async (_url, init) => ({
      ok: true, status: 200,
      arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ balance_infos: [{ currency: 'CNY', total_balance: init.headers.authorization === 'Bearer first-test-key' ? '11' : '22' }] }))())).buffer,
    }),
  }))

  const pending = service.getState(false)
  await new Promise<void>(resolve => setImmediate(resolve))
  settings.providers.deepseek.apiKeyRef = 'SECOND_KEY'
  host.emit('loader/volatile-update')
  await service.getState(true)
  release?.()
  const state = await pending

  assert.deepEqual(snapshotBySource(state.snapshots, 'deepseek', 'api')?.balances, [{ amount: 22, currency: 'CNY' }])
  assert.equal(Object.values(state.snapshots).some(item => item.balances[0]?.amount === 11), false, 'old in-flight response must never be written under any key')
})

test('Kimi and Moonshot auto discovery reads separate credentials, crosses RPC, and preserves stale quotas', async () => {
  const host = contextStub({ settings: { 'llm-pi-ai': { providers: {
    moonshot: { baseURL: 'https://api.moonshot.ai/v1', apiKeyEnv: 'WALLET_KEY' },
    'custom-code': { baseURL: 'https://api.kimi.ai/coding/v1', apiKeyEnv: 'CODE_KEY' },
  } } }, credentials: { WALLET_KEY: 'fake-wallet', CODE_KEY: 'fake-code' } })
  const get = host.ctx.get.bind(host.ctx)
  host.ctx.get = name => name === 'llm' ? { listProviders: () => [{ id: 'moonshot' }, { id: 'custom-code' }] } : get(name)
  const requests: Array<{ url: string; key: string }> = []
  let failure: 'auth' | 'parse' | undefined
  const service = createBalanceLine(host.ctx, deps(host, { fetch: async (url, init) => {
    requests.push({ url, key: init.headers.authorization! })
    if (url.includes('moonshot')) return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => ({ code: 0, data: { available_balance: 100 } }))())).buffer }
    assert.equal(init.headers['user-agent'], 'KimiCLI/1.6')
    return { ok: failure !== 'auth', status: failure === 'auth' ? 401 : 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(await (async () => failure === 'parse' ? {} : ({
      usages: { limit_5h: { used_ratio: 0.25 }, limit_month_total: { used_ratio: 0.5 } },
    }))())).buffer }
  } }))
  const state = await service.getState(false)
  assert.deepEqual(requests, [
    { url: 'https://api.moonshot.ai/v1/users/me/balance', key: 'Bearer fake-wallet' },
    { url: 'https://api.kimi.ai/coding/v1/usages', key: 'Bearer fake-code' },
  ])
  assert.deepEqual(snapshotBySource(state.snapshots, 'kimi', 'api')?.balances, [{ amount: 100, currency: 'CNY' }])
  assert.deepEqual(snapshotBySource(state.snapshots, 'kimi', 'coding-plan')?.windows, [{ id: '5h', usedPercent: 25 }, { id: 'month', usedPercent: 50 }])
  const invocation = TYPERT.invocations.find(invocation => invocation.method === 'getState')!
  const codec = invocation.result.create() as { parse(value: unknown): unknown }
  codec.parse(JSON.parse(JSON.stringify(state)))
  const report = await service.describeCredentials()
  assert.ok(Object.values(report.credentials).some(item => item.ref === 'WALLET_KEY' && item.configured))
  assert.ok(Object.values(report.credentials).some(item => item.ref === 'CODE_KEY' && item.configured))
  for (const kind of ['auth', 'parse'] as const) {
    failure = kind
    const nextSnapshots = (await service.getState(true)).snapshots
    const stale = snapshotBySource(nextSnapshots, 'kimi', 'coding-plan')!
    assert.deepEqual(stale.windows, snapshotBySource(state.snapshots, 'kimi', 'coding-plan')?.windows)
    assert.equal(stale.error?.kind, kind)
    assert.equal(stale.stale, true)
  }
  for (const secret of ['fake-code', 'fake-wallet']) assert.equal(JSON.stringify({ state, report }).includes(secret), false)
  host.dispose()
})

test('desktop account login reads its wallets without resolving or using an API key', async () => {
  const host = contextStub({ credentials: { DEEPSEEK_API_KEY: 'unrelated-api-key' } })
  const get = host.ctx.get.bind(host.ctx)
  let accountReads = 0
  const account = {
    getPlatformSession: async () => ({ origin: 'https://platform.deepseek.com', token: 'account-token' }),
    getBalance: async () => {
      accountReads++
      return { status: 'ready', value: [{ currency: 'CNY', balance: '12.50' }], bonusWallets: [{ currency: 'CNY', balance: '3.25' }] }
    },
  }
  host.ctx.get = name => name === 'deepseekAccount' ? account
    : name === 'llm' ? { listProviders: () => [{ id: 'deepseek-account' }, { id: 'deepseek-official' }] } : get(name)
  const http = fetchStub()
  const service = createBalanceLine(host.ctx, deps(host, { fetch: http.fetch }))
  const state = await service.getState(false)
  assert.deepEqual(state.snapshots['deepseek:account']?.balances, [{ amount: 15.75, currency: 'CNY', granted: 3.25, toppedUp: 12.5 }])
  assert.deepEqual(state.snapshots['deepseek:api']?.balances, [{ amount: 66.28, currency: 'CNY' }])
  assert.equal(accountReads, 1)
  assert.deepEqual(http.urls, ['https://api.deepseek.com/user/balance'])
  const report = await service.describeCredentials()
  assert.deepEqual(report.credentials['deepseek:account'], { candidates: [], configured: true, source: 'account', writable: false })
  assert.doesNotMatch(JSON.stringify({ state, report }), /account-token|unrelated-api-key/)
})

function accountHarness(options: { present?: boolean; apiKey?: string } = {}) {
  const host = contextStub({
    // Account mode must ignore both inherited and explicit API credentials/endpoints.
    settings: { 'balance-line': { providers: { 'deepseek-account': {
      mode: 'account', apiKeyRef: 'UNRELATED_KEY', baseUrl: 'https://unrelated.example',
    } } } },
    credentials: { DEEPSEEK_API_KEY: options.apiKey ?? 'other-account-key', UNRELATED_KEY: 'override-key' },
  })
  let token: string | undefined = 'first-login'
  let balance: unknown = { status: 'ready', value: [{ currency: 'CNY', balance: '9' }], bonusWallets: [] }
  let read = async () => balance
  let reads = 0
  const account = {
    getPlatformSession: async () => token === undefined ? null : { token, origin: 'https://platform.deepseek.com' },
    getBalance: async () => { reads++; return read() },
  }
  const get = host.ctx.get.bind(host.ctx)
  const lookedUp: string[] = []
  host.ctx.get = name => name === 'deepseekAccount' ? (options.present === false ? undefined : account)
    : name === 'llm' ? { listProviders: () => [{ id: 'deepseek-account' }] }
    : name === 'credentials' ? { resolve: async (ref: string) => { lookedUp.push(ref); return undefined } } : get(name)
  const http = fetchStub()
  const service = createBalanceLine(host.ctx, deps(host, { fetch: http.fetch }))
  return { host, service, http, lookedUp, reads: () => reads,
    setToken(value: string | undefined) { token = value },
    setBalance(value: unknown) { balance = value },
    setRead(value: () => Promise<unknown>) { read = value },
  }
}

test('account mode without the host service never falls back to API credentials or endpoint overrides', async () => {
  const h = accountHarness({ present: false })
  const state = await h.service.getState(false)
  assert.deepEqual(h.http.urls, [])
  assert.deepEqual(h.lookedUp, [])
  assert.equal(state.snapshots['deepseek:account']?.error?.kind, 'config')
  assert.deepEqual((await h.service.describeCredentials()).credentials['deepseek:account'], {
    candidates: [], configured: false, source: 'account', writable: false,
  })
})

test('account sign-out and replacement login clear cached balances even during the success throttle', async () => {
  const h = accountHarness()
  assert.equal((await h.service.getState(false)).snapshots['deepseek:account']?.balances[0]?.amount, 9)
  h.setToken(undefined)
  const signedOut = await h.service.getState(false)
  assert.deepEqual(signedOut.snapshots['deepseek:account']?.balances, [])
  assert.equal(signedOut.snapshots['deepseek:account']?.stale, undefined)
  assert.equal(signedOut.snapshots['deepseek:account']?.error?.kind, 'config')
  h.setToken('replacement-login')
  h.setBalance({ status: 'ready', value: [{ currency: 'USD', balance: '0' }], bonusWallets: [] })
  assert.deepEqual((await h.service.getState(false)).snapshots['deepseek:account']?.balances, [
    { amount: 0, currency: 'USD', toppedUp: 0, granted: 0 },
  ])
  assert.equal(h.reads(), 2)
  assert.deepEqual(h.lookedUp, [])
  assert.deepEqual(h.http.urls, [])
})

test('failed or invalid account wallets retain only the same login success as stale', async () => {
  const h = accountHarness()
  await h.service.getState(false)
  for (const [body, kind] of [[{ status: 'failed' }, 'http'], [{ status: 'ready', value: [{ currency: 'CNY', balance: 'NaN' }], bonusWallets: [] }, 'parse']] as const) {
    h.setBalance(body)
    const snapshot = (await h.service.getState(true)).snapshots['deepseek:account']
    assert.equal(snapshot?.balances[0]?.amount, 9)
    assert.equal(snapshot?.stale, true)
    assert.equal(snapshot?.error?.kind, kind)
  }
  h.setToken('new-account')
  const snapshot = (await h.service.getState(false)).snapshots['deepseek:account']
  assert.deepEqual(snapshot?.balances, [])
  assert.equal(snapshot?.stale, undefined)
})

test('late account balance cannot populate the cache after login changes', async () => {
  const h = accountHarness()
  let release!: (value: unknown) => void
  let started!: () => void
  const start = new Promise<void>(resolve => { started = resolve })
  h.setRead(() => { started(); return new Promise(resolve => { release = resolve }) })
  const pending = h.service.getState(false)
  await start
  h.setToken('second-account')
  h.setRead(async () => ({ status: 'ready', value: [{ currency: 'CNY', balance: '22' }], bonusWallets: [] }))
  release({ status: 'ready', value: [{ currency: 'CNY', balance: '999' }], bonusWallets: [] })
  assert.equal((await pending).snapshots['deepseek:account']?.balances[0]?.amount, 22)
  assert.equal((await h.service.getState(false)).snapshots['deepseek:account']?.balances[0]?.amount, 22)
})

test('host sign-out event clears an account read and rejects its late result', async () => {
  const h = accountHarness()
  await h.service.getState(false)
  let release!: (value: unknown) => void
  let started!: () => void
  const start = new Promise<void>(resolve => { started = resolve })
  h.setRead(() => { started(); return new Promise(resolve => { release = resolve }) })
  const pending = h.service.getState(true)
  await start
  h.setToken(undefined)
  h.host.emit('deepseek-account/signed-out')
  release({ status: 'ready', value: [{ currency: 'CNY', balance: '999' }], bonusWallets: [] })
  const snapshot = (await pending).snapshots['deepseek:account']
  assert.deepEqual(snapshot?.balances, [])
  assert.equal(snapshot?.error?.kind, 'config')
})

test('arbitrary account service errors never expose grants in RPC failures', async () => {
  const h = accountHarness()
  h.setRead(async () => { throw new Error('authorization first-login private details') })
  const state = await h.service.getState(false)
  assert.equal(state.snapshots['deepseek:account']?.error?.kind, 'http')
  assert.doesNotMatch(JSON.stringify(state), /first-login|private details/)
})
