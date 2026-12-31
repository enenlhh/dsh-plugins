import assert from 'node:assert/strict'
import test from 'node:test'

import { TitleFlashManager, type TitleEnv } from '../../src/client/title.ts'

class FakeEnv implements TitleEnv {
  titleValue = 'DSH'
  ticks: Array<() => void> = []
  stopped = 0

  get title() { return this.titleValue }
  set title(value: string) { this.titleValue = value }

  interval(callback: () => void): () => void {
    this.ticks.push(callback)
    return () => { this.stopped += 1 }
  }

  tick(): void {
    for (const tick of this.ticks) tick()
  }
}

test('flashing alternates the bell prefix over the base title', () => {
  const env = new FakeEnv()
  const manager = new TitleFlashManager(env)
  manager.update(true, 2)
  assert.equal(env.titleValue, '🔔 2 · DSH')
  env.tick()
  assert.equal(env.titleValue, 'DSH')
  env.tick()
  assert.equal(env.titleValue, '🔔 2 · DSH')
  manager.dispose()
  assert.equal(env.titleValue, 'DSH')
  assert.equal(env.stopped, 1)
})

test('repeated updates with the same facts are no-ops', () => {
  const env = new FakeEnv()
  const manager = new TitleFlashManager(env)
  manager.update(true, 2)
  const ticks = env.ticks.length
  manager.update(true, 2)
  assert.equal(env.ticks.length, ticks)
  manager.dispose()
})

test('a count change keeps the base and raises the number', () => {
  const env = new FakeEnv()
  const manager = new TitleFlashManager(env)
  manager.update(true, 2)
  manager.update(true, 3)
  assert.equal(env.titleValue, '🔔 3 · DSH')
  manager.dispose()
})

test('an external title rename is adopted as the new base', () => {
  const env = new FakeEnv()
  const manager = new TitleFlashManager(env)
  manager.update(true, 1)
  env.titleValue = 'Refactor login'
  env.tick()
  assert.equal(env.titleValue, '🔔 1 · Refactor login')
  manager.update(false, 0)
  assert.equal(env.titleValue, 'Refactor login')
})

test('dispose without flashing leaves the title untouched', () => {
  const env = new FakeEnv()
  const manager = new TitleFlashManager(env)
  manager.dispose()
  assert.equal(env.titleValue, 'DSH')
})
