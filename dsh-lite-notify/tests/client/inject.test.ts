import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, inject } from '../../src/client/index.tsx'

test('the client module declares every service it reads', () => {
  for (const service of ['uiSession', 'uiSession:sessionStatus', 'sessions', 'locale', 'remote', 'configForms', 'slots', 'remote:models']) {
    assert.ok(inject.includes(service), `inject must include ${service}`)
  }
  // `uiWorkspace` only powers click-through navigation and mounts in a separate
  // inject: a profile without it keeps the reminders and the settings page.
  assert.equal(inject.includes('uiWorkspace'), false, 'uiWorkspace must not be a hard dependency')
})

test('the client module exports an apply function', () => {
  assert.equal(typeof apply, 'function')
})
