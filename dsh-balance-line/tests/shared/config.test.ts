import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/config.ts'

test('the default config carries no provider overrides and no stored order', () => {
  assert.deepEqual(DEFAULT_CONFIG.providers, {})
  assert.deepEqual(DEFAULT_CONFIG.order, [])
})

test('normalizeConfig returns the defaults for anything that is not a section object', () => {
  for (const raw of [undefined, null, 'nope', 42, [], true]) {
    assert.deepEqual(normalizeConfig(raw), DEFAULT_CONFIG, `expected defaults for ${JSON.stringify(raw)}`)
  }
})

test('normalizeConfig fills missing fields from the defaults', () => {
  assert.deepEqual(normalizeConfig({}), DEFAULT_CONFIG)
  assert.deepEqual(normalizeConfig({ refresh: {} }).refresh, DEFAULT_CONFIG.refresh)
  assert.deepEqual(normalizeConfig({ display: {} }).display, DEFAULT_CONFIG.display)
})

test('normalizeConfig ignores legacy models and sources keys instead of migrating them', () => {
  const config = normalizeConfig({
    models: [{ provider: 'deepseek-official', model: 'deepseek-flash', sourceId: 'deepseek', mode: 'api' }],
    sources: { deepseek: { baseUrl: 'https://legacy.example', apiKeyRef: 'LEGACY_KEY' } },
    providers: { zai: { mode: 'coding-plan', sourceId: 'zai' } },
  })

  assert.deepEqual(Object.keys(config).sort(), ['display', 'order', 'providers', 'refresh'])
  assert.deepEqual(config.providers, { zai: { mode: 'coding-plan', sourceId: 'zai' } })
  assert.deepEqual(config.order, ['zai'])
})

test('normalizeConfig clamps the refresh policy into sane ranges', () => {
  assert.deepEqual(normalizeConfig({ refresh: { intervalMinutes: 9999, turnEndDelayMs: -5, minIntervalSeconds: 1e9 } }).refresh, {
    intervalMinutes: 1440,
    turnEndDelayMs: 0,
    minIntervalSeconds: 3600,
  })
  assert.deepEqual(normalizeConfig({ refresh: { intervalMinutes: 0.4 } }).refresh, {
    ...DEFAULT_CONFIG.refresh,
    intervalMinutes: 1,
  })
  assert.deepEqual(normalizeConfig({ refresh: { intervalMinutes: 'soon' } }).refresh, DEFAULT_CONFIG.refresh)
})

test('normalizeConfig keeps the thresholds ordered, falling back to both defaults', () => {
  assert.deepEqual(normalizeConfig({ display: { thresholdWarnPercent: 70, thresholdCriticalPercent: 90 } }).display, {
    thresholdWarnPercent: 70,
    thresholdCriticalPercent: 90,
    progressBar: true,
  })
  assert.deepEqual(normalizeConfig({ display: { thresholdWarnPercent: 99, thresholdCriticalPercent: 50 } }).display, DEFAULT_CONFIG.display)
  assert.deepEqual(normalizeConfig({ display: { thresholdWarnPercent: 90, thresholdCriticalPercent: 90 } }).display, DEFAULT_CONFIG.display)
  assert.deepEqual(normalizeConfig({ display: { thresholdWarnPercent: 200, thresholdCriticalPercent: 300 } }).display, DEFAULT_CONFIG.display)
})

test('normalizeConfig treats a non-boolean progress bar flag as the default', () => {
  assert.equal(normalizeConfig({ display: { progressBar: false } }).display.progressBar, false)
  assert.equal(normalizeConfig({ display: { progressBar: 'yes' } }).display.progressBar, true)
})

test('normalizeConfig never throws, whatever the document contains', () => {
  const hostile = {
    models: [{ provider: { toString: () => 'p' }, model: 'm', sourceId: [], mode: {} }],
    sources: { a: { apiKeyRef: 42, baseUrl: {} } },
    refresh: { intervalMinutes: Number.NaN, turnEndDelayMs: Number.POSITIVE_INFINITY },
    display: { thresholdWarnPercent: Number.NEGATIVE_INFINITY, progressBar: null },
  }

  const config = normalizeConfig(hostile)

  assert.deepEqual(config, {
    order: [],
    providers: {},
    refresh: DEFAULT_CONFIG.refresh,
    display: DEFAULT_CONFIG.display,
  })
})
