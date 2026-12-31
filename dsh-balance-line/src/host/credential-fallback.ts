import type { CredentialLookup } from './credentials.ts'

/**
 * Last-resort environment lookup, used ONLY when the platform credential service
 * cannot answer (service absent or throws). When the platform answers normally —
 * including answering "not configured" — its answer is authoritative and no
 * fallback is consulted.
 *
 * Only environment variables are read here. The plugin runs in the same host
 * process as `dsh-credentials-local`, which owns `.credentials.yaml` permission
 * (0600) and schema checks; this wrapper never parses that file itself.
 *
 * `source` values are suffixed `(direct)` so the settings page states where a key
 * came from. Blank or whitespace-only values count as not configured.
 */
export interface FallbackDeps {
  /** Defaults to the process environment. */
  environment?: Record<string, string | undefined>
}

export function withCredentialFallback(platform: CredentialLookup, deps: FallbackDeps = {}): CredentialLookup {
  const environment = deps.environment ?? process.env

  const fromEnvironment = (ref: string): { value: string; source: string } | undefined => {
    const value = environment[ref]
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim()
    return trimmed === '' ? undefined : { value: trimmed, source: 'env (direct)' }
  }

  return {
    resolve: async ref => {
      try {
        return await platform.resolve(ref)
      } catch {
        return fromEnvironment(ref)
      }
    },
    describe: async ref => {
      try {
        return await platform.describe(ref)
      } catch {
        const fallback = fromEnvironment(ref)
        if (fallback === undefined) return { configured: false, writable: false }
        return { configured: true, source: fallback.source, writable: false }
      }
    },
  }
}
