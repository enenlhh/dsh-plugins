/**
 * Types that cross the plugin's own RPC boundary (`notifierState/getSummary`).
 * They live in `shared` so the browser half can import them type-only without
 * pulling host runtime code into the client bundle.
 */

/** One AI summary, or an empty text when the host has none for the session. */
export interface SummaryEntry {
  sessionId: string
  text: string
  at: number
  /** Bumps on every stored summary; the client waits for one beyond its peek. */
  generation: number
}

/** The result envelope every RPC call resolves to: failures are returned, not thrown. */
export type RemoteResult<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
