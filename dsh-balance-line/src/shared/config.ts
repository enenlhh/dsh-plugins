import type { UsageMode } from './types.ts'

/**
 * Per-provider mode. `auto` (the default) means "use the source this provider
 * suggests, in that source's primary mode" — which is what lets a provider whose
 * key DSH already holds work without any configuration at all.
 */
export type ProviderMode = UsageMode | 'hidden' | 'auto'

/** Configuration for one DSH provider; only deviations from `auto` are stored. */
export interface ProviderConfigEntry {
  mode: ProviderMode
  /** Override the suggested data source. */
  sourceId?: string
  /** Endpoint override for this provider (mirrors, self-hosted instances). */
  baseUrl?: string
  /** Credential ref override for this provider. */
  apiKeyRef?: string
  /** Secret Key credential ref override for signed AK/SK sources; pairs with `apiKeyRef`. */
  secretKeyRef?: string
  /** Explicit organization Admin credential; never inherits inference refs. */
  adminKeyRef?: string
  /** Non-secret numeric user ID paired with an admin credential (New API account mode). */
  userId?: string
}

export interface RefreshConfig {
  /** Idle refresh cadence. */
  intervalMinutes: number
  /** Delay after a turn ends before refreshing, to let the provider settle. */
  turnEndDelayMs: number
  /** Hard floor between two real HTTP calls for the same source. */
  minIntervalSeconds: number
}

export interface DisplayConfig {
  /** Used percentage at which the reading turns amber. */
  thresholdWarnPercent: number
  /** Used percentage at which the reading turns red. */
  thresholdCriticalPercent: number
  progressBar: boolean
}

/** The plugin's whole configuration, persisted in the DSH settings namespace. */
export interface BalanceLineConfig {
  /** Display order of providers; providers missing here follow in catalog order. */
  order: string[]
  /** Per-provider overrides, keyed by DSH provider id. */
  providers: Record<string, ProviderConfigEntry>
  refresh: RefreshConfig
  display: DisplayConfig
}

export const DEFAULT_CONFIG: BalanceLineConfig = {
  order: [],
  providers: {},
  refresh: {
    intervalMinutes: 5,
    turnEndDelayMs: 2000,
    minIntervalSeconds: 60,
  },
  display: {
    thresholdWarnPercent: 80,
    thresholdCriticalPercent: 95,
    progressBar: true,
  },
}

const PROVIDER_MODES: readonly ProviderMode[] = ['api', 'account', 'coding-plan', 'admin', 'hidden', 'auto']

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function clampInt(value: unknown, minimum: number, maximum: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.round(value)))
}

/** Own-key dictionary write that never touches the object's prototype. */
function isSafeKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

function normalizeRefresh(value: unknown): RefreshConfig {
  const root = asRecord(value) ?? {}
  const defaults = DEFAULT_CONFIG.refresh
  return {
    intervalMinutes: clampInt(root.intervalMinutes, 1, 1440, defaults.intervalMinutes),
    turnEndDelayMs: clampInt(root.turnEndDelayMs, 0, 60_000, defaults.turnEndDelayMs),
    minIntervalSeconds: clampInt(root.minIntervalSeconds, 0, 3600, defaults.minIntervalSeconds),
  }
}

function normalizeDisplay(value: unknown): DisplayConfig {
  const root = asRecord(value) ?? {}
  const defaults = DEFAULT_CONFIG.display

  const progressBar = typeof root.progressBar === 'boolean' ? root.progressBar : defaults.progressBar
  const thresholdWarnPercent = clampInt(root.thresholdWarnPercent, 1, 100, defaults.thresholdWarnPercent)
  const thresholdCriticalPercent = clampInt(root.thresholdCriticalPercent, 1, 100, defaults.thresholdCriticalPercent)

  // An unordered pair of thresholds cannot color anything sensibly, so fall back
  // to both defaults rather than silently reinterpreting what the user meant.
  if (thresholdWarnPercent >= thresholdCriticalPercent) return { ...defaults, progressBar }

  return { thresholdWarnPercent, thresholdCriticalPercent, progressBar }
}

function normalizeProviders(value: unknown): Record<string, ProviderConfigEntry> {
  const root = asRecord(value)
  if (root === undefined) return {}

  const providers: Record<string, ProviderConfigEntry> = {}
  for (const [id, raw] of Object.entries(root)) {
    if (!isSafeKey(id)) continue
    const entry = asRecord(raw)
    if (entry === undefined) continue

    const rawMode = cleanString(entry.mode)
    const mode: ProviderMode = PROVIDER_MODES.includes(rawMode as ProviderMode)
      ? (rawMode as ProviderMode)
      : 'auto'

    const normalized: ProviderConfigEntry = { mode }
    const sourceId = cleanString(entry.sourceId)
    if (sourceId !== '') normalized.sourceId = sourceId
    const baseUrl = cleanString(entry.baseUrl)
    if (baseUrl !== '') normalized.baseUrl = baseUrl
    const apiKeyRef = cleanString(entry.apiKeyRef)
    if (apiKeyRef !== '') normalized.apiKeyRef = apiKeyRef
    const secretKeyRef = cleanString(entry.secretKeyRef)
    if (secretKeyRef !== '') normalized.secretKeyRef = secretKeyRef
    const adminKeyRef = cleanString(entry.adminKeyRef)
    if (adminKeyRef !== '') normalized.adminKeyRef = adminKeyRef
    // Accept an integer literal in a hand-edited JSON settings file as well as a string.
    const userId = typeof entry.userId === 'number' && Number.isSafeInteger(entry.userId) && entry.userId >= 0
      ? String(entry.userId)
      : cleanString(entry.userId)
    if (userId !== '') normalized.userId = userId

    setOwn(providers, id, normalized)
  }
  return providers
}

/** Keep the stored order sane and append providers it does not mention. */
function normalizeOrder(value: unknown, providers: Record<string, ProviderConfigEntry>): string[] {
  const order: string[] = []
  if (Array.isArray(value)) {
    for (const raw of value) {
      const id = cleanString(raw)
      if (id === '' || !isSafeKey(id) || order.includes(id)) continue
      order.push(id)
    }
  }
  for (const id of Object.keys(providers)) {
    if (!isSafeKey(id)) continue
    if (!order.includes(id)) order.push(id)
  }
  return order
}

/**
 * Turn whatever the hand-editable settings document contains into a usable
 * config. Deliberately never throws: the settings provider calls the schema
 * synchronously at registration time, and a dirty section must not block the
 * plugin from loading. Malformed pieces fall back to defaults instead.
 */
export function normalizeConfig(raw: unknown): BalanceLineConfig {
  const root = asRecord(raw) ?? {}
  const providers = normalizeProviders(root.providers)

  return {
    order: normalizeOrder(root.order, providers),
    providers,
    refresh: normalizeRefresh(root.refresh),
    display: normalizeDisplay(root.display),
  }
}

const PROVIDER_HINTS: ReadonlyArray<{ sourceId: string; pattern: RegExp }> = [
  // The gateway owns the balance, regardless of the model vendor in its route id.
  { sourceId: 'sub2api', pattern: /sub-?2-?api/ },
  { sourceId: 'newapi', pattern: /new[-_]?api/ },
  // Same rule for OpenRouter: `openrouter-deepseek` relays bill against OpenRouter credits.
  { sourceId: 'openrouter', pattern: /openrouter/ },
  { sourceId: 'zai', pattern: /(zai|zhipu|bigmodel|glm)/ },
  { sourceId: 'kimi', pattern: /(kimi|moonshot)/ },
  // Then OpenCode, and before deepseek: the Zen Go route that serves a DeepSeek model
  // is literally named `opencode-go-deepseek`, and a bare `/deepseek/` test placed any
  // earlier would claim it for the DeepSeek account.
  { sourceId: 'opencode', pattern: /opencode/ },
  { sourceId: 'deepseek', pattern: /deepseek/ },
]

/** Volcengine auto-detection accepts only these exact route ids (case-insensitive). */
const VOLCENGINE_PROVIDER_IDS: ReadonlySet<string> = new Set(['volces', 'volcengine'])
/**
 * MiMo queries fixed official hosts (`fixedBaseUrl`), so like Volcengine it must
 * never bind to a route merely containing `mimo` (e.g. a third-party `mimo-relay`).
 */
const MIMO_PROVIDER_IDS: ReadonlySet<string> = new Set([
  'mimo', 'xiaomi-mimo', 'xiaomimimo', 'mimo-token-plan', 'xiaomi-mimo-token-plan',
])

/**
 * New vendor sources use exact route-id sets (like Volcengine) rather than loose
 * model-name substrings: a route named `minimax-m2` on a relay is a model label,
 * not proof that its account is MiniMax official.
 */
const EXACT_SOURCE_PROVIDER_IDS: ReadonlyMap<string, string> = new Map([
  ['siliconflow', 'siliconflow'], ['siliconflow-cn', 'siliconflow'], ['siliconflow-com', 'siliconflow'],
  ['minimax', 'minimax'], ['minimax-cn', 'minimax'], ['minimax-io', 'minimax'],
  ['stepfun', 'stepfun'], ['stepfun-cn', 'stepfun'], ['stepfun-ai', 'stepfun'],
])

const HOST_HINTS: ReadonlyArray<{ sourceId: string; pattern: RegExp }> = [
  { sourceId: 'deepseek', pattern: /(^|\.)api\.deepseek\.com$/ },
  { sourceId: 'zai', pattern: /(^|\.)(api\.z\.ai|open\.bigmodel\.cn|bigmodel\.cn)$/ },
  { sourceId: 'kimi', pattern: /(^|\.)(api\.kimi\.(com|ai)|api\.moonshot\.(cn|ai)|moonshot\.cn)$/ },
  { sourceId: 'opencode', pattern: /(^|\.)opencode\.ai$/ },
  { sourceId: 'sub2api', pattern: /(^|\.)(sub2api\.org|pincc\.ai)$/ },
  { sourceId: 'openrouter', pattern: /(^|\.)openrouter\.ai$/ },
  { sourceId: 'volcengine', pattern: /(^|\.)(volces\.com|volcengineapi\.com)$/ },
  { sourceId: 'siliconflow', pattern: /(^|\.)api\.siliconflow\.(cn|com)$/ },
  { sourceId: 'minimax', pattern: /(^|\.)(api\.minimaxi\.com|api\.minimax\.cn|api\.minimax\.io)$/ },
  { sourceId: 'stepfun', pattern: /(^|\.)api\.stepfun\.(com|ai)$/ },
  { sourceId: 'mimo', pattern: /(^|\.)xiaomimimo\.com$/ },
]

/** Exact official API host only: OpenAI-compatible gateway names do not count. */
export function isOfficialOpenAIEndpoint(baseUrl: string | undefined): boolean {
  if (baseUrl === undefined) return false
  try {
    const url = new URL(baseUrl.trim())
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname === 'api.openai.com'
  } catch {
    return false
  }
}

/**
 * Official OpenAI cannot be polled, regardless of a provider's route label.
 * Exact Volcengine route ids and known provider-id hints come next, then official
 * endpoint hosts. Unknown custom gateways return `undefined` rather than guessing
 * Sub2API or Volcengine: third-party relays rarely speak Sub2API's `/v1/usage` and
 * do not own the user's official account balance. A genuine Sub2API deployment is
 * matched by its route id, a known Sub2API host, or an explicit `sourceId` choice
 * in settings.
 */
export function suggestSourceId(providerId: string, baseUrl?: string): string | undefined {
  if (isOfficialOpenAIEndpoint(baseUrl)) return 'openai'
  const normalized = providerId.trim().toLowerCase()
  if (VOLCENGINE_PROVIDER_IDS.has(normalized)) return 'volcengine'
  if (MIMO_PROVIDER_IDS.has(normalized)) return 'mimo'
  const exactSource = EXACT_SOURCE_PROVIDER_IDS.get(normalized)
  if (exactSource !== undefined) return exactSource

  // An exact known official endpoint host is stronger evidence than a loose model
  // name in a route id (e.g. route `glm-4` or `minimax-m2` served by `openrouter.ai`).
  if (baseUrl !== undefined) {
    let host: string | undefined
    try {
      host = new URL(baseUrl.trim()).host.toLowerCase()
    } catch {
      host = undefined
    }
    if (host !== undefined) {
      for (const hint of HOST_HINTS) {
        if (hint.pattern.test(host)) return hint.sourceId
      }
    }
  }

  for (const hint of PROVIDER_HINTS) {
    if (hint.pattern.test(normalized)) return hint.sourceId
  }

  if (baseUrl === undefined) return normalized === 'openai' || normalized === 'openai-official' ? 'openai' : undefined
  return undefined
}
