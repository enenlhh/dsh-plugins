import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { ROOT, packageJson } from './verify-support.mjs'

const manifest = packageJson()

// Host half: the loader imports the package main and calls apply(ctx, config).
const host = await import(pathToFileURL(path.join(ROOT, manifest.exports['.'].default)).href)
assert.equal(typeof host.apply, 'function', 'the host bundle must export apply')

// Browser half: evaluate the classic-script envelope with a shell stub, then
// drive the real apply() with a fake Client context and dispose everything.
const ALLOWED_REQUIRES = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'])
const nodeRequire = createRequire(path.join(ROOT, 'package.json'))
let definition
const context = vm.createContext({
  window: { __ModuleLoader__: { load(value) { definition = value } } },
  require: name => {
    assert.ok(ALLOWED_REQUIRES.has(name), `the bundle required a module outside the shell table: ${name}`)
    return nodeRequire(name)
  },
})
const clientPath = path.join(ROOT, manifest.exports['./client'].default)
new vm.Script(readFileSync(clientPath, 'utf8'), { filename: 'client.js' }).runInContext(context)
assert.equal(definition?.id, manifest.name, 'the module loader id must equal the package name')
const client = definition.factory(name => context.require(name))
assert.equal(typeof client.apply, 'function', 'the client bundle must export apply')
assert.ok(client.inject.includes('uiSession:sessionStatus'), 'the client must inject the session status table')

const effects = []
const slots = []
const statusListeners = new Set()
const status = {
  getSnapshot: () => new Map(),
  subscribe: listener => { statusListeners.add(listener); return () => statusListeners.delete(listener) },
}
let owner = ''
const ctx = {
  effect: callback => {
    const dispose = callback()
    if (typeof dispose === 'function') effects.push(dispose)
    return dispose
  },
  on: () => () => {},
  get: () => undefined,
  locale: {
    register: () => () => {},
    bind: () => key => key,
    getSnapshot: () => ({ active: 'zh-CN' }),
    subscribe: () => () => {},
  },
  slots: {
    inject: (name, callback) => {
      owner = name
      const dispose = callback()
      owner = ''
      return dispose
    },
    register: (options, render) => {
      slots.push({ owner, options, render })
      return () => {}
    },
  },
  configForms: {
    get: () => ({
      getSnapshot: () => ({ status: 'ready', value: {}, revision: 1, writable: true, mode: 'host' }),
      subscribe: () => () => {},
      mutate: async () => true,
    }),
  },
  uiSession: { sessionStatus: status },
  sessions: { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } },
}
ctx.remote = { $mount: async () => () => {} }
// The client mounts its settings page through a second-phase inject.
ctx.inject = (_names, callback) => { callback(ctx) }
client.apply(ctx)
const row = slots.find(slot => slot.options.name === 'plugins.row.config')
assert.ok(row, 'the client must register the Plugin Manager configuration row')
assert.equal(row.options.key, 'dsh-lite-notify#lite-notify')
assert.equal(row.options.locale, 'lite-notify')
assert.equal(row.render({ view: 'summary', t: key => key }), 'configSummary')
assert.ok(statusListeners.size > 0, 'the notifier must subscribe to the session status table')
for (const dispose of effects.reverse()) dispose()
assert.equal(statusListeners.size, 0, 'dispose must unsubscribe from the status table')
console.log(`Prebuilt JS runtime smoke passed: ${manifest.name}@${manifest.version} on ${process.version}; fake client context only.`)
