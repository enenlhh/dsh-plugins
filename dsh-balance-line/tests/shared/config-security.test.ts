import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeConfig } from '../../src/shared/config.ts'

test('normalizeConfig ignores prototype-polluting keys and preserves normal prototypes', () => {
  const hostile = JSON.parse(`{
    "providers": {
      "__proto__": { "mode": "hidden", "polluted": true },
      "constructor": { "mode": "hidden" },
      "prototype": { "mode": "hidden" },
      "deepseek": { "mode": "api", "secretKeyRef": "  SK_REF  " }
    },
    "sources": {
      "__proto__": { "apiKeyRef": "EVIL" },
      "constructor": { "baseUrl": "https://evil.example" },
      "zai": { "secretKeyRef": "  Z_SK  ", "apiKeyRef": "  Z_AK  " }
    },
    "order": ["__proto__", "constructor", "deepseek", "deepseek"]
  }`)

  const config = normalizeConfig(hostile)
  assert.equal(Object.getPrototypeOf(config.providers), Object.prototype)
  assert.ok(!Object.hasOwn(config.providers, '__proto__'))
  assert.ok(!Object.hasOwn(config.providers, 'constructor'))
  assert.ok(!Object.hasOwn(config.providers, 'prototype'))
  assert.deepEqual(Object.keys(config.providers), ['deepseek'])
  assert.deepEqual(config.order, ['deepseek'])
  assert.equal(config.providers.deepseek?.secretKeyRef, 'SK_REF')
  assert.equal(Object.hasOwn(config, 'sources'), false)
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined)
})

test('legacy models and sources keys are ignored, including prototype-named providers', () => {
  const config = normalizeConfig({
    models: [
      { provider: '__proto__', model: 'm', sourceId: 'zai', mode: 'api' },
      { provider: 'kimi', model: 'm', sourceId: 'kimi', mode: 'api' },
    ],
    sources: { zai: { apiKeyRef: 'Z_AK', baseUrl: 'https://legacy.example' } },
  })

  assert.deepEqual(config.providers, {})
  assert.deepEqual(config.order, [])
  assert.deepEqual(Object.keys(config).sort(), ['display', 'order', 'providers', 'refresh'])
})
