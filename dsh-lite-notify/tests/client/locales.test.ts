import assert from 'node:assert/strict'
import test from 'node:test'

import { en, zh } from '../../src/client/locales.ts'

test('each alternate-language button writes a prompt in its advertised language', () => {
  assert.equal(zh.presetEnglish, 'English')
  assert.match(zh.presetEnglishText, /in English/i)
  assert.equal(en.presetEnglish, '中文')
  assert.match(en.presetEnglishText, /中文/)
})

test('both dictionaries expose the identical key set', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
})

test('no entry is empty in either language', () => {
  for (const [dictionary, name] of [[en, 'en'], [zh, 'zh']] as const) {
    for (const [key, value] of Object.entries(dictionary)) {
      assert.ok(typeof value === 'string' && value.trim().length > 0, `${name}.${key} must be a non-empty string`)
    }
  }
})
