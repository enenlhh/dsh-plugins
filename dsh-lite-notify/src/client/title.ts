/**
 * Title-flash channel: alternates a `🔔 <count> · <base>` prefix into
 * `document.title` while sessions need attention, and restores the app's own
 * title afterwards. The base title is re-based whenever an external writer (the
 * shell renames the tab with the current session) changes it while a flash is
 * running.
 */

export interface TitleEnv {
  get title(): string
  set title(value: string)
  interval(callback: () => void, ms: number): () => void
}

export function documentTitleEnv(doc: Document): TitleEnv {
  return {
    get title() { return doc.title },
    set title(value: string) { doc.title = value },
    interval(callback, ms) {
      const view = doc.defaultView
      if (view === null) return () => {}
      const handle = view.setInterval(callback, ms)
      return () => { view.clearInterval(handle) }
    },
  }
}

const FLASH_INTERVAL_MS = 1000

interface TitleChannel {
  update(active: boolean, count: number): void
  dispose(): void
}

export class TitleFlashManager implements TitleChannel {
  readonly #env: TitleEnv
  #active = false
  #count = 0
  #base: string | undefined
  #lastWritten: string | undefined
  #stopInterval: (() => void) | undefined
  #showBell = false

  constructor(env: TitleEnv) {
    this.#env = env
  }

  update(active: boolean, count: number): void {
    if (active === this.#active && count === this.#count) return
    if (!active) {
      this.#stop()
      return
    }
    this.#active = true
    this.#count = count
    // Every state change announces itself with the bell before alternating.
    this.#showBell = false
    if (this.#stopInterval === undefined) {
      this.#stopInterval = this.#env.interval(() => this.#tick(), FLASH_INTERVAL_MS)
    }
    this.#tick()
  }

  dispose(): void {
    this.#stop()
  }

  #stop(): void {
    this.#stopInterval?.()
    this.#stopInterval = undefined
    if (this.#active && this.#lastWritten !== undefined && this.#env.title === this.#lastWritten) {
      this.#env.title = this.#base ?? this.#lastWritten
    }
    this.#active = false
    this.#count = 0
    this.#base = undefined
    this.#lastWritten = undefined
    this.#showBell = false
  }

  #tick(): void {
    if (!this.#active) return
    const current = this.#env.title
    let rebased = false
    if (current !== this.#lastWritten && current !== this.#base) {
      // First activation, or the shell renamed the tab with the visible session.
      this.#base = current
      rebased = true
    }
    this.#showBell = rebased ? true : !this.#showBell
    const written = this.#showBell ? this.flashTitle() : this.#base ?? ''
    this.#env.title = written
    this.#lastWritten = written
  }

  flashTitle(): string {
    return `🔔 ${this.#count} · ${this.#base ?? ''}`
  }
}

/** No-document guard so the module stays importable under node:test. */
export function createTitleChannel(): TitleChannel {
  if (typeof document === 'undefined') {
    return { update: () => {}, dispose: () => {} }
  }
  return new TitleFlashManager(documentTitleEnv(document))
}
