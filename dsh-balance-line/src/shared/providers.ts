import { isOfficialOpenAIEndpoint, suggestSourceId, type BalanceLineConfig } from './config.ts'
import type { SourceCatalog, SourceCatalogEntry } from './display.ts'
import type { UsageMode } from './types.ts'

/**
 * Provider-level resolution: which data source and reading mode a DSH
 * provider maps to. A source category does not establish account identity.
 *
 * The readings this plugin shows are **account-level** — every model behind one
 * provider shares the same balance or quota — so the configuration unit is the
 * provider, not the model. Configuration stores only deviations: an absent entry
 * means "figure it out", which is what makes the plugin work with zero setup for
 * a provider whose key DSH already has.
 */

export type ProviderResolutionReason =
  /** Explicitly configured. */
  | 'configured'
  /** Nothing configured; the suggestion was used. */
  | 'auto'
  /** The user hid this provider. */
  | 'hidden'
  /** The provider has no data source the plugin knows. */
  | 'unknown-source'
  /** The data source cannot serve the requested mode. */
  | 'unsupported'
  /** The official service exposes no usable public balance/quota capability. */
  | 'capability-unavailable'
  /** A self-hosted source needs an endpoint before anything can be read. */
  | 'needs-endpoint'

export interface ProviderResolution {
  provider: string
  /** Data source to read, or null when there is nothing to show. */
  sourceId: string | null
  /** Mode to read it in, or null when there is nothing to show. */
  mode: UsageMode | null
  reason: ProviderResolutionReason
  baseUrl?: string
  /** True when the endpoint came from this plugin's own settings (an explicit choice). */
  baseUrlPinned?: boolean
  apiKeyRef?: string
  secretKeyRef?: string
  /** Snapshot key the browser looks up; present only when sourceId and mode are set. */
  key?: string
  /** Non-secret user ID paired with an admin credential (New API). */
  userId?: string
  /** Optional source sub-variant distinguishing products sharing one mode (Volcengine coding vs agent plan). */
  variant?: string
}

/**
 * Parse the provider's HTTP(S) API base. Most billing adapters use only
 * the origin. Path-mounted sites also need the deployment prefix.
 */
function httpEndpoint(url: string | undefined): URL | undefined {
  if (url === undefined) return undefined
  try {
    const parsed = new URL(url.trim())
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : undefined
  } catch {
    return undefined
  }
}

export function originOf(url: string | undefined): string | undefined {
  return httpEndpoint(url)?.origin
}

/** Path-bearing endpoint shared by the host and client. Never carry URL credentials or query values. */
export function endpointHintOf(value: string | undefined): string | undefined {
  const url = httpEndpoint(value)
  return url === undefined ? undefined : url.origin + url.pathname
}

/** New API strips exactly one trailing /v1. Other path components identify the site. */
export function newApiSiteBase(value: string | undefined): string | undefined {
  return endpointHintOf(value)?.replace(/\/+$/, '').replace(/\/v1$/i, '')
}

/** Kimi Code and Moonshot use distinct keys and billing endpoints. */
export function kimiMode(provider: string, endpoint?: string): UsageMode {
  const origin = originOf(endpoint)
  if (origin !== undefined) {
    const host = new URL(origin).hostname
    if (host === 'api.kimi.com' || host === 'api.kimi.ai') return 'coding-plan'
    if (host === 'api.moonshot.cn' || host === 'api.moonshot.ai') return 'api'
  }
  return /(?:^|[^a-z])kimi[-_ ]?(?:for[-_ ]?coding|coding|code)(?:$|[^a-z])/i.test(provider)
    ? 'coding-plan' : 'api'
}

/** MiMo Token Plan lives on its own origin/key line; pay-as-you-go uses the default `api` mode. */
export function mimoMode(provider: string, endpoint?: string): UsageMode {
  const origin = originOf(endpoint)
  if (origin !== undefined) {
    const host = new URL(origin).hostname
    if (host.startsWith('token-plan') && host.endsWith('.xiaomimimo.com')) return 'coding-plan'
  }
  return /token[-_ ]?plan/i.test(provider) ? 'coding-plan' : 'api'
}

function originOfDefault(source: SourceCatalogEntry | undefined, mode: UsageMode): string | undefined {
  if (source === undefined) return undefined
  return originOf(source.defaultBaseUrl[mode])
}

function pathnameOf(urlString: string | undefined): string | undefined {
  if (urlString === undefined) return undefined
  try {
    return new URL(urlString).pathname
  } catch {
    return undefined
  }
}

/**
 * Volcengine coding-plan variant from inputs identical on Host and Client:
 * pathname of the provider endpoint (`/api/plan` = Agent Plan, `/api/coding` = Coding Plan)
 * and provider route id. `endpointHint` carries path on both sides via RPC endpointHints.
 */
export function volcenginePlanVariant(provider: string, endpointHint?: string): 'agent' | 'coding' {
  const path = pathnameOf(endpointHint)
  if (path !== undefined) {
    if (path.startsWith('/api/plan')) return 'agent'
    if (path.startsWith('/api/coding')) return 'coding'
  }
  return /agent[-_]?plan|(?:^|[-_])afp(?:$|[-_])/i.test(provider) ? 'agent' : 'coding'
}

/**
 * Volcengine Auto mode: plan endpoints (`/api/coding` or `/api/plan`) or plan-named
 * route ids use `coding-plan`; pay-as-you-go (`/api/v3`, plain `volces` routes) keeps
 * the existing `api` account-balance default.
 */
export function volcengineAutoMode(provider: string, endpointHint?: string): UsageMode {
  const path = pathnameOf(endpointHint)
  if (path !== undefined) {
    if (path.startsWith('/api/coding') || path.startsWith('/api/plan')) return 'coding-plan'
    if (path.startsWith('/api/v3')) return 'api'
  }
  if (/coding|agent[-_]?plan|(?:^|[-_])afp(?:$|[-_])/i.test(provider)) return 'coding-plan'
  return 'api'
}

/** Official default and mirror origins declared for this source+mode in the catalog. */
export function officialOriginsFor(source: SourceCatalogEntry | undefined, mode: UsageMode): string[] {
  if (source === undefined) return []
  const listed = source.officialOrigins?.[mode]
  if (listed !== undefined) return listed
  const fallback = originOfDefault(source, mode)
  return fallback === undefined ? [] : [fallback]
}

/** Pure, platform-independent 32-bit FNV-1a hash (key disambiguation only, never security). */
function hash32(text: string, seed: number): string {
  let hash = seed >>> 0
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * Canonical request base for adapters that drop the API version suffix.
 */
function baseKeyOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim().replace(/\/+$/, '').replace(/\/v\d+$/i, '')
  return trimmed === '' ? undefined : trimmed
}

/**
 * Stable target/snapshot key for one account instance.
 *
 * An account instance is identified by source + mode + variant + effective request
 * base + credential-ref identity. Signed AK/SK sources ignore profile `apiKeyEnv`
 * (`ownerKeyEnv`) because their credentials never come from the inference key env.
 */
export function instanceTargetKey(
  source: SourceCatalogEntry | undefined,
  resolution: Pick<ProviderResolution, 'provider' | 'sourceId' | 'mode' | 'baseUrl' | 'apiKeyRef' | 'secretKeyRef' | 'userId' | 'variant'>,
  ownerKeyEnv?: string,
): string {
  const sourceId = resolution.sourceId as string
  const mode = resolution.mode as UsageMode
  const baseKey = `${sourceId}:${mode}`
  if (mode === 'account') return baseKey

  const hasSecretPair = (source?.secretCredentialRefs?.[mode]?.length ?? 0) > 0
  const effectiveOwnerKeyEnv = hasSecretPair ? undefined : ownerKeyEnv
  const base = sourceId === 'newapi' ? newApiSiteBase : baseKeyOf
  const effectiveBase = source?.fixedBaseUrl === true
    ? originOfDefault(source, mode)
    : base(resolution.baseUrl) ?? originOfDefault(source, mode)
  const officialBases = officialOriginsFor(source, mode).map(baseKeyOf)
  const onOfficialOrigin = effectiveBase !== undefined && officialBases.includes(effectiveBase)
  const hasExplicitRef = resolution.apiKeyRef !== undefined || resolution.secretKeyRef !== undefined
  const defaultRef = source?.credentialRefs[mode]?.[0]
  const nonDefaultOwnerEnv = effectiveOwnerKeyEnv !== undefined && effectiveOwnerKeyEnv !== defaultRef
  if (onOfficialOrigin && !hasExplicitRef && !nonDefaultOwnerEnv && resolution.variant === undefined) return baseKey

  const accessRef = resolution.apiKeyRef ?? (hasSecretPair ? defaultRef : undefined)
  const secretRef = resolution.secretKeyRef ?? source?.secretCredentialRefs?.[mode]?.[0]
  const credentialIdentity = accessRef !== undefined
    ? `ref:${accessRef}`
    : effectiveOwnerKeyEnv !== undefined
      ? `env:${effectiveOwnerKeyEnv}`
      : mode === 'admin' ? '' : `provider:${resolution.provider}`
  const parts = [
    effectiveBase ?? '',
    resolution.variant ?? '',
    credentialIdentity,
    secretRef ?? '',
    mode === 'admin' ? (resolution.userId ?? '') : '',
  ]
  const serialized = JSON.stringify(parts)
  return `${baseKey}:${hash32(serialized, 0x811c9dc5)}${hash32(serialized, 0x9e3779b9)}`
}

function autoModeFor(source: SourceCatalogEntry, provider: string, baseUrl: string | undefined, endpointHint?: string): UsageMode | undefined {
  if (source.id === 'deepseek' && provider === 'deepseek-account') return 'account'
  if (source.id === 'kimi') return kimiMode(provider, baseUrl)
  if (source.id === 'mimo') return mimoMode(provider, baseUrl)
  if (source.id === 'volcengine') return volcengineAutoMode(provider, endpointHint)
  return source.modes.find(mode => mode !== 'admin')
}

export interface ResolveProviderInput {
  provider: string
  config: BalanceLineConfig
  catalog: SourceCatalog
  /** Provider API base: suggests a source and supplies its request origin. */
  endpointHint?: string
  /** Owner-declared `apiKeyEnv` credential ref name (not a secret), for instance identity. */
  ownerKeyEnv?: string
}

function withTarget(
  resolution: ProviderResolution,
  source: SourceCatalogEntry,
  ownerKeyEnv?: string,
): ProviderResolution {
  if (resolution.sourceId === null || resolution.mode === null) return resolution
  return { ...resolution, key: instanceTargetKey(source, { ...resolution, sourceId: resolution.sourceId, mode: resolution.mode }, ownerKeyEnv) }
}

/**
 * Resolve one provider. `auto` picks the source the provider id (or its endpoint)
 * suggests and that source's primary mode, so a provider DSH already has a key
 * for starts working without touching the settings page.
 */
export function resolveProvider(input: ResolveProviderInput): ProviderResolution {
  const ownerKeyEnv = input.ownerKeyEnv
  const entry = Object.hasOwn(input.config.providers, input.provider) ? input.config.providers[input.provider] : undefined
  const accountMode = entry?.mode === 'account' || ((entry?.mode ?? 'auto') === 'auto' && input.provider === 'deepseek-account')
  let sourceId = entry?.sourceId ?? suggestSourceId(input.provider, accountMode ? undefined : entry?.baseUrl ?? input.endpointHint) ?? null
  const declared = sourceId === 'newapi' ? endpointHintOf(input.endpointHint) : originOf(input.endpointHint)
  const explicitBaseUrl = entry?.baseUrl
  const baseUrl = explicitBaseUrl ?? declared
  const apiKeyRef = entry?.apiKeyRef
  const secretKeyRef = entry?.secretKeyRef
  const base: Pick<ProviderResolution, 'provider' | 'baseUrl' | 'baseUrlPinned' | 'apiKeyRef' | 'secretKeyRef'> = {
    provider: input.provider,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(explicitBaseUrl === undefined ? {} : { baseUrlPinned: true }),
    ...(apiKeyRef === undefined ? {} : { apiKeyRef }),
    ...(secretKeyRef === undefined ? {} : { secretKeyRef }),
  }

  if (entry?.mode === 'hidden') {
    return { ...base, sourceId: null, mode: null, reason: 'hidden' }
  }

  // Even an explicit gateway adapter must never send credentials to a guessed
  // /v1/usage endpoint on official OpenAI. A pinned third-party URL remains a gateway.
  // Account-only DeepSeek reads ignore API endpoints and keys altogether.
  if (!(accountMode && sourceId === 'deepseek') && isOfficialOpenAIEndpoint(baseUrl)) sourceId = 'openai'

  if (sourceId === null) {
    return { ...base, sourceId: null, mode: null, reason: 'unknown-source' }
  }

  const source = input.catalog.find(candidate => candidate.id === sourceId)
  if (source === undefined) {
    return { ...base, sourceId, mode: null, reason: 'unknown-source' }
  }

  // Privileged admin reads are opt-in and use only the explicit `adminKeyRef`
  // (surfaced as `apiKeyRef` on the resolution/target). Never inherit a provider
  // inference key, secret pair, or unpinned custom origin.
  if (entry?.mode === 'admin' && source.modes.includes('admin')) {
    if (source.adminEditableBaseUrl !== true) {
      return withTarget({
        provider: input.provider, sourceId, mode: 'admin', reason: 'configured',
        ...(source.defaultBaseUrl.admin === undefined ? {} : { baseUrl: source.defaultBaseUrl.admin }), baseUrlPinned: true,
        ...(entry.adminKeyRef === undefined ? {} : { apiKeyRef: entry.adminKeyRef }),
      }, source, ownerKeyEnv)
    }
    if (source.adminOfficialOrigins !== undefined && source.adminOfficialOrigins.length > 0) {
      // Allowlisted official origins only (e.g. MiniMax Admin balance): an Admin
      // key never follows a third-party gateway endpoint.
      const requestedOrigin = originOf(entry.baseUrl ?? input.endpointHint)
      const mappedOrigin = requestedOrigin === undefined ? undefined : (source.adminOriginMap?.[requestedOrigin] ?? requestedOrigin)
      const allowed = mappedOrigin !== undefined && source.adminOfficialOrigins.includes(mappedOrigin)
      const adminBaseUrl = allowed ? mappedOrigin : source.defaultBaseUrl.admin
      return withTarget({
        provider: input.provider, sourceId, mode: 'admin', reason: 'configured',
        ...(adminBaseUrl === undefined ? {} : { baseUrl: adminBaseUrl }), baseUrlPinned: true,
        ...(entry.adminKeyRef === undefined ? {} : { apiKeyRef: entry.adminKeyRef }),
      }, source, ownerKeyEnv)
    }
    // Self-hosted admin reads (e.g. New API account balance): the endpoint names
    // the instance and must be present before anything can be queried.
    const adminBaseUrl = baseUrl
    if (adminBaseUrl === undefined || adminBaseUrl.trim() === '') {
      return { provider: input.provider, sourceId, mode: null, reason: 'needs-endpoint' }
    }
    return withTarget({
      provider: input.provider, sourceId, mode: 'admin', reason: 'configured',
      baseUrl: adminBaseUrl,
      baseUrlPinned: true,
      ...(entry.adminKeyRef === undefined ? {} : { apiKeyRef: entry.adminKeyRef }),
      ...(entry.userId === undefined ? {} : { userId: entry.userId }),
    }, source, ownerKeyEnv)
  }

  // Admin is never chosen automatically or by sources that do not declare it.
  if (entry?.mode === 'admin') return { ...base, sourceId, mode: null, reason: 'unsupported' }

  if (source.unavailable !== undefined) {
    return { ...base, sourceId, mode: null, reason: 'capability-unavailable' }
  }

  if (entry?.mode === 'api' || entry?.mode === 'account' || entry?.mode === 'coding-plan') {
    if (!source.modes.includes(entry.mode)) {
      return { ...base, sourceId, mode: null, reason: 'unsupported' }
    }
    const variant = sourceId === 'volcengine' && entry.mode === 'coding-plan'
      ? { variant: volcenginePlanVariant(input.provider, input.endpointHint) }
      : {}
    return withTarget({ ...base, ...variant, sourceId, mode: entry.mode, reason: 'configured' }, source, ownerKeyEnv)
  }

  // Auto: Kimi's endpoint/route distinguishes the subscription from the wallet;
  // other sources use their primary mode.
  if (source.requiresBaseUrl && baseUrl === undefined) {
    return { ...base, sourceId, mode: null, reason: 'needs-endpoint' }
  }
  const mode = autoModeFor(source, input.provider, baseUrl, input.endpointHint)
  if (mode === undefined || !source.modes.includes(mode)) {
    return { ...base, sourceId, mode: null, reason: 'unsupported' }
  }
  const variant = sourceId === 'volcengine' && mode === 'coding-plan'
    ? { variant: volcenginePlanVariant(input.provider, input.endpointHint) }
    : {}
  return withTarget({ ...base, ...variant, sourceId, mode, reason: 'auto' }, source, ownerKeyEnv)
}

/**
 * Display order: the configured order first, then any provider the caller knows
 * about that the order does not mention yet (so a newly configured provider never
 * disappears from the page).
 */
export function orderProviders(providers: readonly string[], config: BalanceLineConfig): string[] {
  const ordered = config.order.filter(provider => providers.includes(provider))
  const missing = providers.filter(provider => !ordered.includes(provider))
  return [...ordered, ...missing]
}
