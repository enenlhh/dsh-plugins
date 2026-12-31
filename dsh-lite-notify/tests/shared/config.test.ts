import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/config.ts'

test('normalizeConfig keeps every field of a complete document', () => {
  const config = normalizeConfig({
    enabled: false,
    condition: 'always',
    events: { completed: false, failed: false, approval: false, question: false },
    sound: false,
    titleFlash: false,
    bodyMode: 'llm-summary',
    summaryModel: { provider: 'zai', model: 'glm-4.7' },
    summaryPrompt: '自定义提示词',
  })
  assert.deepEqual(config, {
    enabled: false,
    condition: 'always',
    events: { completed: false, failed: false, approval: false, question: false },
    sound: false,
    titleFlash: false,
    bodyMode: 'llm-summary',
    summaryModel: { provider: 'zai', model: 'glm-4.7' },
    summaryPrompt: '自定义提示词',
  })
})

test('normalizeConfig trims the custom prompt and drops empty ones', () => {
  assert.equal(normalizeConfig({ summaryPrompt: '  提示词  ' }).summaryPrompt, '提示词')
  for (const raw of ['', '   ', null, 42]) {
    assert.equal(normalizeConfig({ summaryPrompt: raw }).summaryPrompt, undefined, `junk ${String(raw)} must fall back`)
  }
})

test('normalizeConfig falls back to defaults for junk without throwing', () => {
  for (const raw of [undefined, null, 42, 'x', [], { condition: 'whenever' }, { events: 'all' }]) {
    assert.deepEqual(normalizeConfig(raw), DEFAULT_CONFIG, `junk ${String(raw)} must yield defaults`)
  }
})

test('normalizeConfig merges partial sections over defaults', () => {
  const config = normalizeConfig({ condition: 'always', events: { approval: false } })
  assert.equal(config.condition, 'always')
  assert.equal(config.events.approval, false)
  assert.equal(config.events.completed, true)
  assert.equal(config.sound, true)
  assert.equal(config.titleFlash, true)
})

test('normalizeConfig rejects non-boolean event values with defaults', () => {
  const config = normalizeConfig({ events: { completed: 'yes', failed: 1, approval: null, question: true } })
  assert.deepEqual(config.events, { completed: true, failed: true, approval: true, question: true })
})

test('normalizeConfig accepts the common hand-edited boolean spellings', () => {
  const config = normalizeConfig({
    enabled: 0,
    events: { completed: 1, failed: 'false', approval: 'true', question: 0 },
  })
  assert.equal(config.enabled, false)
  assert.deepEqual(config.events, { completed: true, failed: false, approval: true, question: false })
})

test('normalizeConfig keeps malformed section shapes on defaults', () => {
  const config = normalizeConfig({ events: [], condition: 5 })
  assert.deepEqual(config.events, DEFAULT_CONFIG.events)
  assert.equal(config.condition, DEFAULT_CONFIG.condition)
})
