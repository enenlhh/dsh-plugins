import assert from 'node:assert/strict'
import test from 'node:test'

import { en, zh } from '../../src/client/locales.ts'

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
