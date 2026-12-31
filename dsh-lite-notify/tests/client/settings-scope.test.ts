import assert from 'node:assert/strict'
import test from 'node:test'

import { notifierSettings, settingsEditable } from '../../src/client/settings-scope.ts'
import type { ConfigFormLike, ConfigFormSnapshotLike, SettingsPathOp } from '../../src/client/types.ts'

function fakeForm(initial: unknown): ConfigFormLike<unknown> & { setValue(value: unknown): void } {
  let snapshot: ConfigFormSnapshotLike<unknown> = { status: 'ready', value: initial, revision: 1, writable: true }
  const listeners = new Set<() => void>()
  const mutations: Array<readonly SettingsPathOp[]> = []
  return {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    mutate: async ops => { mutations.push(ops); return false },
    setValue(value: unknown) {
      snapshot = { ...snapshot, value, revision: snapshot.revision! + 1 }
      for (const listener of listeners) listener()
    },
  }
}

test('an unanswered namespace keeps value undefined', () => {
  const scope = notifierSettings(fakeForm(undefined))
  assert.equal(scope.getSnapshot().value, undefined)
})

test('a stored section decodes through the lenient normalizer', () => {
  const form = fakeForm({ condition: 'always', junk: 'dropped', events: { approval: false } })
  const scope = notifierSettings(form)
  const config = scope.getSnapshot().value!
  assert.equal(config.condition, 'always')
  assert.equal(config.events.approval, false)
  assert.equal(config.events.completed, true)
  assert.equal('junk' in config, false)
})

test('the decoded snapshot identity is stable until the form changes', () => {
  const form = fakeForm({ sound: false })
  const scope = notifierSettings(form)
  const first = scope.getSnapshot()
  assert.equal(scope.getSnapshot(), first)
  form.setValue({ sound: true })
  assert.notEqual(scope.getSnapshot(), first)
  assert.equal(scope.getSnapshot().value?.sound, true)
})

test('mutate passes operations through and reports rejection', async () => {
  const form = fakeForm({})
  const scope = notifierSettings(form)
  const ops: SettingsPathOp[] = [{ op: 'set', path: ['sound'], value: false }]
  assert.equal(await scope.mutate(ops), false)
})

test('settingsEditable gates on ready, revision, and writability', () => {
  const scope = notifierSettings(fakeForm({}))
  assert.equal(settingsEditable(scope.getSnapshot()), true)
  const unwritable = notifierSettings({
    getSnapshot: () => ({ status: 'ready' as const, value: {}, revision: 1, writable: false }),
    subscribe: () => () => {},
    mutate: async () => false,
  })
  assert.equal(settingsEditable(unwritable.getSnapshot()), false)
})
