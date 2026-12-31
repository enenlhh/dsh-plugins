import assert from 'node:assert/strict'
import test from 'node:test'

import { chimeNotes, playChime } from '../../src/client/audio.ts'

test('the done chime is a rising two-note figure', () => {
  const notes = chimeNotes('done')
  assert.equal(notes.length, 2)
  assert.ok(notes[1]!.frequency > notes[0]!.frequency)
  assert.ok(notes[1]!.startOffsetMs > notes[0]!.startOffsetMs)
})

test('the alert chime is a repeated beep, distinct from done', () => {
  const notes = chimeNotes('alert')
  assert.equal(notes.length, 2)
  assert.equal(notes[0]!.frequency, notes[1]!.frequency)
  assert.equal(notes[0]!.type, 'triangle')
  assert.notEqual(chimeNotes('done')[0]!.frequency, notes[0]!.frequency)
})

test('playChime degrades to false without an audio device API', () => {
  assert.equal('AudioContext' in globalThis, false)
  assert.equal(playChime('done'), false)
})

test('playChime skips scheduling while the context is suspended', async () => {
  const scheduled: number[] = []
  class FakeAudioContext {
    state = 'suspended'
    currentTime = 0
    destination = {}
    resume() { this.state = 'running'; return Promise.resolve() }
    createOscillator() {
      return {
        type: '',
        frequency: { setValueAtTime(frequency: number) { scheduled.push(frequency) } },
        connect() {},
        start() {},
        stop() {},
      }
    }
    createGain() {
      return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }
    }
  }
  ;(globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext
  try {
    assert.equal(playChime('done'), false)
    assert.deepEqual(scheduled, [], 'a suspended context must not queue notes')
  } finally {
    delete (globalThis as { AudioContext?: unknown }).AudioContext
  }
})
