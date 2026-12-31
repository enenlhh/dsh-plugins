import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create } from 'react-test-renderer'

import { SettingsSection } from '../../src/client/SettingsSection.tsx'
import { StatusLine } from '../../src/client/StatusLine.tsx'
import { en, zh } from '../../src/client/locales.ts'
import { modeLabelFor, partsToText, statusParts } from '../../src/client/status-text.ts'
import { describeStatus } from '../../src/shared/display.ts'
import { toSourceCatalog } from '../../src/host/catalog.ts'
import { normalizeConfig } from '../../src/shared/config.ts'
import { resolveProvider } from '../../src/shared/providers.ts'
import type { Translate } from '../../src/client/context.ts'

function makeT(dict: Record<string, string>): Translate {
  return (key, params) => {
    let text = dict[key] ?? key
    for (const [name, value] of Object.entries(params ?? {})) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
}

test('modeLabelFor distinguishes OpenAI spend, MiniMax balance, New API wallet and New API key quota', () => {
  const t = makeT(en as Record<string, string>)
  assert.equal(modeLabelFor('openai', 'admin', t), 'Organization spend (Admin Key)')
  assert.equal(modeLabelFor('minimax', 'admin', t), 'Balance (Admin Key)')
  assert.equal(modeLabelFor('newapi', 'admin', t), 'Account balance (access token)')
  assert.equal(modeLabelFor('newapi', 'api', t), 'API key quota')
  assert.equal(modeLabelFor('deepseek', 'api', t), 'API Key balance')
})

test('StatusLine renders New API unlimited key tokenUsage as spend with explanation, not a fake balance or loading', () => {
  const catalog = toSourceCatalog()
  const config = normalizeConfig({ providers: { relay: { sourceId: 'newapi', mode: 'api', baseUrl: 'https://relay.example/v1' } } })
  const resolution = resolveProvider({ provider: 'relay', config, catalog, endpointHint: 'https://relay.example/v1' })
  assert.ok(resolution.key)
  const snapshot = {
    sourceId: 'newapi', mode: 'api' as const, fetchedAt: 1000,
    balances: [], windows: [], tokenUsage: { amount: 12.34, currency: 'USD' },
  }
  for (const [dict, expected] of ([[en, 'Used $12.34'], [zh, '已用 $12.34']] as const)) {
    const t = makeT(dict)
    const html = renderToStaticMarkup(h(StatusLine, {
      t,
      settings: { getSnapshot: () => ({ value: config }), subscribe: () => () => undefined } as never,
      useProjection: (() => ({ next: { provider: 'relay', model: 'm' } })) as never,
      balanceLine: {
        getSnapshot: () => ({ status: 'ready', catalog, snapshots: { [resolution.key!]: snapshot } }),
        subscribe: () => () => undefined,
      } as never,
    }))
    assert.ok(html.includes(expected), html)
    assert.equal(html.includes('Reading…') || html.includes('读取中'), false)
  }
})

test('StatusLine tooltip labels New API admin wallet balance with its own mode label', () => {
  const catalog = toSourceCatalog()
  const config = normalizeConfig({ providers: { relay: { sourceId: 'newapi', mode: 'admin', adminKeyRef: 'NA_TOK', baseUrl: 'https://relay.example/v1', userId: '5' } } })
  const resolution = resolveProvider({ provider: 'relay', config, catalog, endpointHint: 'https://relay.example/v1' })
  const snapshot = { sourceId: 'newapi', mode: 'admin' as const, fetchedAt: 1000, balances: [{ amount: 9.5, currency: 'USD' }], windows: [] }
  const html = renderToStaticMarkup(h(StatusLine, {
    t: makeT(en as Record<string, string>),
    settings: { getSnapshot: () => ({ value: config }), subscribe: () => () => undefined } as never,
    useProjection: (() => ({ next: { provider: 'relay', model: 'm' } })) as never,
    balanceLine: {
      getSnapshot: () => ({ status: 'ready', catalog, snapshots: { [resolution.key!]: snapshot } }),
      subscribe: () => () => undefined,
    } as never,
  }))
  assert.ok(html.includes('$9.50'))
  assert.ok(html.includes('Account balance (access token)'), html)
})

test('New API admin settings show endpoint, userId and access-token fields and validate numeric userId before save', async context => {
  const t = makeT(en as Record<string, string>)
  const catalog = toSourceCatalog()
  const stored: { value: Record<string, unknown> } = {
    value: { providers: { relay: { sourceId: 'newapi', mode: 'admin', adminKeyRef: 'NA_TOKEN', baseUrl: 'https://relay.example/v1', userId: '12' } } },
  }
  const mutations: unknown[] = []
  const scope = {
    getSnapshot: () => ({ status: 'ready' as const, value: normalizeConfig(stored.value), revision: 1, writable: true, mode: 'host' as const }),
    subscribe: () => () => undefined,
    set: async () => undefined,
    unset: async () => undefined,
    mutate: async (ops: unknown) => { mutations.push(ops); return true },
  }
  const store = {
    getSnapshot: () => ({ status: 'ready' as const, catalog, snapshots: {}, credentials: {}, checkedAt: 1000, models: [] }),
    subscribe: () => () => undefined,
    invalidate: () => undefined,
    refresh: async () => undefined,
    refreshCredentials: async () => undefined,
    refreshModels: async () => undefined,
  }
  const credentials = { set: async () => ({ ok: true as const, value: undefined }), unset: async () => ({ ok: true as const, value: undefined }) }

  const ssr = renderToStaticMarkup(h(SettingsSection, { t, balanceLine: store, settings: scope, credentials } as never))
  assert.ok(ssr.includes('aria-label="User ID"'), 'userId input is shown')
  assert.ok(ssr.includes('aria-label="Endpoint"'), 'adminEditableBaseUrl allows editing the instance endpoint')
  assert.ok(ssr.includes('system access token'), 'New API specific admin guidance is shown')
  assert.equal(ssr.includes('aria-label="API key (optional)"') || ssr.includes('Credential name (optional)'), false, 'inference key field is hidden in admin mode')

  let renderer!: ReturnType<typeof create>
  await act(async () => {
    renderer = create(h(SettingsSection, { t, balanceLine: store, settings: scope, credentials } as never))
  })
  context.after(() => { act(() => renderer.unmount()) })

  const findButton = (label: string) => renderer.root.findAllByType('button').find(b => b.props.children === label || (Array.isArray(b.props.children) && b.props.children.join('') === label))!
  const userIdInput = () => renderer.root.findAllByProps({ 'aria-label': 'User ID' })[0]!
  const saveButton = () => findButton('Save settings')

  assert.equal(saveButton().props.disabled, true, 'clean draft cannot save')
  act(() => userIdInput().props.onChange({ target: { value: 'abc' } }))
  assert.equal(saveButton().props.disabled, true, 'non-numeric userId blocks save')
  assert.ok(JSON.stringify(renderer.toJSON()).includes('User ID must be digits only'))

  act(() => userIdInput().props.onChange({ target: { value: '345' } }))
  assert.equal(saveButton().props.disabled, false, 'digit userId enables save')
  await act(async () => { saveButton().props.onClick(); await Promise.resolve() })
  assert.equal(mutations.length, 1)
  const ops = mutations[0] as Array<{ op: string; path: string[]; value: unknown }>
  assert.deepEqual(ops.at(-1), { op: 'set', path: ['providers', 'relay', 'userId'], value: '345' })
})

test('an invalid userId draft left behind after switching mode away from admin never locks global Save', async context => {
  const t = makeT(en as Record<string, string>)
  const catalog = toSourceCatalog()
  const stored: { value: Record<string, unknown> } = {
    value: { providers: { relay: { sourceId: 'newapi', mode: 'admin', adminKeyRef: 'NA_TOKEN', baseUrl: 'https://relay.example/v1', userId: '12' } } },
  }
  const mutations: unknown[] = []
  const scope = {
    getSnapshot: () => ({ status: 'ready' as const, value: normalizeConfig(stored.value), revision: 1, writable: true, mode: 'host' as const }),
    subscribe: () => () => undefined,
    set: async () => undefined,
    unset: async () => undefined,
    mutate: async (ops: unknown) => { mutations.push(ops); return true },
  }
  const store = {
    getSnapshot: () => ({ status: 'ready' as const, catalog, snapshots: {}, credentials: {}, checkedAt: 1000, models: [] }),
    subscribe: () => () => undefined,
    invalidate: () => undefined,
    refresh: async () => undefined,
    refreshCredentials: async () => undefined,
    refreshModels: async () => undefined,
  }
  const credentials = { set: async () => ({ ok: true as const, value: undefined }), unset: async () => ({ ok: true as const, value: undefined }) }

  let renderer!: ReturnType<typeof create>
  await act(async () => { renderer = create(h(SettingsSection, { t, balanceLine: store, settings: scope, credentials } as never)) })
  context.after(() => { act(() => renderer.unmount()) })

  const saveButton = () => renderer.root.findAllByType('button').find(b => b.props.children === 'Save settings')!
  const userIdInput = () => renderer.root.findAllByProps({ 'aria-label': 'User ID' })
  const modeSelect = () => renderer.root.findByProps({ 'aria-label': 'Mode for relay' })

  act(() => userIdInput()[0]!.props.onChange({ target: { value: 'abc' } }))
  assert.equal(saveButton().props.disabled, true, 'visible invalid userId blocks save')

  // Switch mode to api: userId input disappears, so it must NOT keep blocking Save.
  act(() => modeSelect().props.onChange({ target: { value: 'api' } }))
  assert.equal(userIdInput().length, 0, 'userId input hidden outside admin mode')
  assert.equal(saveButton().props.disabled, false, 'hidden userId draft must not lock global Save')
  await act(async () => { saveButton().props.onClick(); await Promise.resolve() })
  assert.equal(mutations.length, 1, 'Save settings submits successfully')
})
