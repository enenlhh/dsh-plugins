import type { UsageMode, UsageReading } from '../../shared/types.ts'

/**
 * Why a source could not produce a reading. The UI maps these onto distinct
 * messages ("not configured" vs "key rejected" vs "temporarily unavailable").
 */
export type SourceFailureKind = 'config' | 'auth' | 'http' | 'network' | 'parse'

export class SourceError extends Error {
  readonly kind: SourceFailureKind

  constructor(kind: SourceFailureKind, message: string) {
    super(message)
    this.name = 'SourceError'
    this.kind = kind
  }
}

/** A fully resolved HTTP request; executed by the host's fetch layer. */
export interface UsageRequest {
  url: string
  headers: Record<string, string>
  /** HTTP method; omitted means GET (existing sources unchanged). */
  method?: 'GET' | 'POST'
  /** Fixed non-secret request body for POST endpoints (never carries key material). */
  body?: string
  /** Sensitive organization credentials must never follow a redirect. */
  redirect?: 'error'
}

export interface RequestInput {
  mode: UsageMode
  apiKey: string
  /**
   * Second credential of a pair, for providers that sign requests instead of
   * sending a bearer token (Volcengine signs with an AK/SK pair). Resolved from
   * `secretRefs`; absent for every bearer-token provider.
   */
  secret?: string
  /** Endpoint override: the plugin's own setting, or the provider's declared host. */
  baseUrl?: string
  /** True when the endpoint is the user's explicit choice, not a suggestion. */
  pinnedBaseUrl?: boolean
  /** Captured reporting instant in epoch milliseconds; parsers never read a clock. */
  now?: number
  /** Non-secret account user ID paired with an admin credential (e.g. New API user ID). */
  userId?: string
  /** Optional source sub-variant (e.g. Volcengine `'coding'` vs `'agent'` plan). */
  variant?: string
  /** URL of the concrete request whose payload is being parsed (set by the host when mirrors are tried). */
  requestUrl?: string
}

/**
 * A secondary request whose parsed fields are merged into the source's primary
 * reading (for a provider that reports a balance and a companion quota on two
 * endpoints). `parse` stays pure and may return only the fields it contributes.
 */
export interface UsageSupplement {
  request: UsageRequest
  parse(payload: unknown, mode: UsageMode, input?: RequestInput): Partial<UsageReading>
}

/**
 * A data source: how to ask for usage, and how to turn the answer into a reading.
 *
 * `request` and `parse` are deliberately separated: `parse` is pure so every
 * provider's payload handling is unit-testable without network access.
 */
export interface UsageSource {
  /** Stable id used in settings and snapshots, e.g. `deepseek`. */
  id: string
  /** Human-readable name shown in the settings page. */
  displayName: string
  /** Modes this source can serve; a mode absent here is not offered in settings. */
  modes: readonly UsageMode[]
  /**
   * Credential refs probed in order for a mode (see `credentialRef`), e.g.
   * `DEEPSEEK_API_KEY`. Mode-dependent because one vendor can need different keys
   * for its pay-as-you-go API and its coding plan.
   */
  credentialRefs(mode: UsageMode): readonly string[]
  /**
   * Refs probed in order for the second half of a credential pair, when the
   * source authenticates by signing rather than by sending a bearer token.
   * A source that declares none is bearer-only.
   */
  secretRefs?(mode: UsageMode): readonly string[]
  /** Endpoint used for a mode when the user configures no override. */
  defaultBaseUrl(mode: UsageMode): string | undefined
  /** Extra official regional origins for a mode (merged with `defaultBaseUrl` and mirror origins). */
  officialOrigins?: Partial<Record<UsageMode, readonly string[]>>
  /** True when the endpoint must be supplied by the user (self-hosted services). */
  requiresBaseUrl?: boolean
  /** True when the adapter signs a fixed official endpoint and ignores `baseUrl`; endpoint edits must not affect targets or cache identity. */
  fixedBaseUrl?: boolean
  /** True when Admin mode reads an endpoint supplied by the user/provider rather than a single fixed URL. */
  adminEditableBaseUrl?: boolean
  /** Official origins Admin reads may target when `adminEditableBaseUrl` is true; others fall back to `defaultBaseUrl('admin')`. */
  adminOfficialOrigins?: readonly string[]
  /** Official origin aliases mapped to an allowlisted Admin origin before the allowlist check. */
  adminOriginMap?: Readonly<Record<string, string>>
  /** True when Admin mode requires `userId` in addition to the Admin credential. */
  adminRequiresUserId?: boolean
  /** False for keyless sources; defaults to true. */
  requiresApiKey?: boolean
  request(input: RequestInput): UsageRequest
  /**
   * Mirror endpoints, tried in order when the primary one fails.
   *
   * Several of these providers are regional (z.ai global vs open.bigmodel.cn
   * China) and answer a wrong-region key with an authentication error rather than
   * a redirect, so a single hard-coded host is wrong for half the users. Adapters
   * that have mirrors declare them here and ignore `input.baseUrl` when the user
   * has explicitly chosen an endpoint.
   */
  fallbackRequests?(input: RequestInput): readonly UsageRequest[]
  /**
   * Additional requests fetched after the primary reading succeeds and merged
   * into it. A failed or unparseable supplement is skipped so the primary
   * reading still shows; an aborted read still stops immediately.
   */
  supplements?(input: RequestInput): readonly UsageSupplement[]
  /** Pure parser: raw JSON payload -> normalized reading. Throws `SourceError`. */
  parse(payload: unknown, mode: UsageMode, input?: RequestInput): UsageReading
}
