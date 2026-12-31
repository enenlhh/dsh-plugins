/**
 * Plugin-owned chimes over WebAudio: no asset files, no binary dependencies.
 * Two tones with distinct timbres: a pleasant rising "done" chime and a
 * double-beep "needs you" alert.
 */

export type ChimeKind = 'done' | 'alert'

export interface ChimeNote {
  readonly frequency: number
  readonly startOffsetMs: number
  readonly durationMs: number
  readonly type: OscillatorType
  readonly gain: number
}

/** Rising fifth pair for "done"; double beep for "needs you". */
export function chimeNotes(kind: ChimeKind): readonly ChimeNote[] {
  if (kind === 'done') {
    return [
      { frequency: 660, startOffsetMs: 0, durationMs: 220, type: 'sine', gain: 0.5 },
      { frequency: 990, startOffsetMs: 140, durationMs: 320, type: 'sine', gain: 0.5 },
    ]
  }
  return [
    { frequency: 440, startOffsetMs: 0, durationMs: 120, type: 'triangle', gain: 0.55 },
    { frequency: 440, startOffsetMs: 200, durationMs: 160, type: 'triangle', gain: 0.55 },
  ]
}

let sharedContext: AudioContext | undefined

function context(): AudioContext | undefined {
  if (sharedContext !== undefined) return sharedContext
  const holder = globalThis as { AudioContext?: typeof AudioContext }
  if (typeof holder.AudioContext !== 'function') return undefined
  try {
    sharedContext = new holder.AudioContext()
  } catch {
    return undefined
  }
  return sharedContext
}

function scheduleNote(audio: AudioContext, note: ChimeNote, volume: number): void {
  const start = audio.currentTime + note.startOffsetMs / 1000
  const end = start + note.durationMs / 1000
  const oscillator = audio.createOscillator()
  const gain = audio.createGain()
  oscillator.type = note.type
  oscillator.frequency.setValueAtTime(note.frequency, start)
  gain.gain.setValueAtTime(0, start)
  gain.gain.linearRampToValueAtTime(note.gain * volume, start + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, end)
  oscillator.connect(gain)
  gain.connect(audio.destination)
  oscillator.start(start)
  oscillator.stop(end + 0.05)
}

/**
 * Play one chime. Returns false when there is no audio device API (tests,
 * headless hosts) or the context could not start; the caller treats sound as
 * best-effort and never lets a chime failure affect the notification.
 */
export function playChime(kind: ChimeKind, volume = 0.35): boolean {
  const audio = context()
  if (audio === undefined) return false
  if (audio.state === 'suspended') {
    // Without user activation currentTime is frozen: scheduling now would queue
    // a stale burst that all sounds the moment something resumes the context.
    // Skip this chime — the notification and title flash remain — and resume so
    // the next chime after a gesture plays cleanly.
    void audio.resume().catch(() => {})
    return false
  }
  for (const note of chimeNotes(kind)) scheduleNote(audio, note, volume)
  return true
}
