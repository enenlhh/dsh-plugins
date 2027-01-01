import { DEFAULT_CONFIG, type BalanceLineConfig } from '../shared/config.ts'
import { originOf, resolveProvider } from '../shared/providers.ts'
import type { UsageMode } from '../shared/types.ts'
import { toSourceCatalog } from './catalog.ts'

const CATALOG = toSourceCatalog()
const NATIVE_DEEPSEEK_IDS = ['deepseek', 'deepseek-official']

/**
 * Inputs for deriving credential refs from the DSH provider configuration.
 * Both namespaces are read as `unknown` because they belong to other plugins.
 */
export interface ProviderCredentialRefsInput {
  sourceId: string
  /** Target owner. Omitting it never searches unrelated provider profiles. */
  provider?: string
  /** Effective request origin; a changed origin needs an explicit credential ref. */
  baseUrl?: string
  mode?: UsageMode
  config?: BalanceLineConfig
  /** The `llm-deepseek` settings namespace, when the host has it. */
  deepseekSettings?: unknown
  /** The `llm-pi-ai` settings namespace, when the host has it. */
  piAiSettings?: unknown
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Discover only the target owner's declared ref, never another provider's key. */
export function providerCredentialRefs(input: ProviderCredentialRefsInput): string[] {
  if (input.mode === 'account' || input.mode === 'admin' || input.provider === undefined) return []
  const config = input.config ?? DEFAULT_CONFIG
  const providers = asRecord(asRecord(input.piAiSettings)?.providers)
  const profile = asRecord(providers?.[input.provider])
  let ref: unknown
  if (profile !== undefined) {
    const baseUrl = typeof profile.baseURL === 'string' ? profile.baseURL : undefined
    const resolution = resolveProvider({ provider: input.provider, endpointHint: baseUrl, config, catalog: CATALOG })
    if (resolution.sourceId !== input.sourceId || resolution.mode === null) return []
    if (input.mode !== undefined && resolution.mode !== input.mode) return []
    if (input.baseUrl !== undefined) {
      const targetOrigin = originOf(input.baseUrl)
      // Without an explicit profile baseURL, use the default origin of the ALREADY
      // resolved mode (not a fresh auto-mode lookup, which would mismatch on overrides).
      const sourceEntry = CATALOG.find(entry => entry.id === input.sourceId)
      const declaredOrigin = profile.baseURL === undefined
        ? originOf(sourceEntry?.defaultBaseUrl[resolution.mode])
        : originOf(baseUrl)
      if (targetOrigin === undefined || declaredOrigin === undefined || targetOrigin !== declaredOrigin) return []
    }
    ref = profile.apiKeyEnv
  } else if (input.sourceId === 'deepseek' && NATIVE_DEEPSEEK_IDS.includes(input.provider)) {
    // The native DeepSeek plugin owns these ids, not every DeepSeek-like relay.
    // Compare against the native section's own baseURL (which may point at a proxy),
    // never blindly against the public api.deepseek.com origin.
    const settings = asRecord(input.deepseekSettings)
    const declaredBase = typeof settings?.baseURL === 'string' && settings.baseURL.trim() !== '' ? settings.baseURL : 'https://api.deepseek.com'
    const declaredOrigin = originOf(declaredBase) ?? 'https://api.deepseek.com'
    if (input.baseUrl !== undefined && originOf(input.baseUrl) !== declaredOrigin) return []
    ref = settings?.apiKeyEnv
  }
  return typeof ref === 'string' && ref.trim() !== '' ? [ref.trim()] : []
}

/**
 * Bind the owner ref before deduplication. The very same names determine target
 * identity, credential lookup, and the browser's snapshot key.
 */
export function providerKeyEnvs(
  piAiSettings: unknown,
  deepseekSettings?: unknown,
  config: BalanceLineConfig = DEFAULT_CONFIG,
): Record<string, string> {
  const providers = asRecord(asRecord(piAiSettings)?.providers)
  const result: Record<string, string> = {}
  const hints = providerEndpointHints(piAiSettings, deepseekSettings)
  const owners = new Set([...Object.keys(providers ?? {}), ...NATIVE_DEEPSEEK_IDS])
  for (const provider of owners) {
    if (provider === '__proto__' || provider === 'constructor' || provider === 'prototype') continue
    const route = resolveProvider({ provider, config, catalog: CATALOG, endpointHint: hints[provider] })
    if (route.mode === null || route.sourceId === null) continue
    const source = CATALOG.find(entry => entry.id === route.sourceId)
    if (source === undefined || source.secretCredentialRefs?.[route.mode]?.length) continue
    const baseUrl = source.fixedBaseUrl ? source.defaultBaseUrl[route.mode] : route.baseUrl ?? source.defaultBaseUrl[route.mode]
    const [ref] = providerCredentialRefs({
      provider, sourceId: route.sourceId, mode: route.mode, baseUrl, config, piAiSettings, deepseekSettings,
    })
    if (ref !== undefined) result[provider] = ref
  }
  return result
}

/**
 * The endpoint each configured DSH provider declares (`llm-pi-ai` profiles carry a
 * `baseURL`). Its origin also supplies the account request endpoint, and a
 * sanitized origin is shared with the browser for consistent resolution.
 */
export function providerEndpointHints(piAiSettings: unknown, deepseekSettings?: unknown): Record<string, string> {
  const providers = asRecord(asRecord(piAiSettings)?.providers)
  const hints: Record<string, string> = {}
  if (providers !== undefined) {
    for (const [providerId, raw] of Object.entries(providers)) {
      const profile = asRecord(raw)
      const baseUrl = profile === undefined ? undefined : profile.baseURL
      if (typeof baseUrl !== 'string') continue
      const trimmed = baseUrl.trim()
      if (trimmed !== '') hints[providerId] = trimmed
    }
  }
  // Native llm-deepseek profiles may carry their own baseURL (e.g. a proxy); include
  // it in the shared hints when pi-ai does not own that id so Host and Client see it.
  const dsSettings = asRecord(deepseekSettings)
  const dsBase = typeof dsSettings?.baseURL === 'string' ? dsSettings.baseURL.trim() : ''
  if (dsBase !== '' && originOf(dsBase) !== undefined) {
    for (const id of NATIVE_DEEPSEEK_IDS) {
      if (providers !== undefined && asRecord(providers[id]) !== undefined) continue
      hints[id] = dsBase
    }
  }
  return hints
}
