/**
 * Types that cross the plugin's own RPC boundary (`notifierState/getSummary`).
 * They live in `shared` so the browser half can import them type-only without
 * pulling host runtime code into the client bundle.
 */

/** A response always identifies the requested turn. Empty text requests a local fallback. */
export interface SummaryEntry {
  sessionId: string
  turn: number
  text: string
  at: number
}

/** The result envelope every RPC call resolves to: failures are returned, not thrown. */
export type RemoteResult<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
