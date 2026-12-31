import type { UsageMode, UsageReading } from '../../shared/types.ts'
import { SourceError, type RequestInput, type UsageRequest, type UsageSource } from './types.ts'

/**
 * New API (and compatible One API forks) speaks two different usage dialects on
 * the same origin:
 *
 * - `api` (inference key): OpenAI-style billing endpoints
 *   `/dashboard/billing/subscription` (`hard_limit_usd`, USD) and
 *   `/dashboard/billing/usage` (`total_usage`, cents). These describe **this
 *   key's allowance**, not the whole site wallet. `hard_limit_usd >= 1e8` is New
 *   API's "unlimited" sentinel — we never turn it into a fake balance, and report
 *   the used amount instead.
 * - `admin` (explicit access token + numeric user ID): `/api/user/self` reports
 *   the **account wallet** (`quota` in site quota units). `/api/status` (public)
 *   supplies `quota_per_unit` and the display currency/exchange rate so a CNY
 *   site or a custom `quota_per_unit` is not mislabeled as 500000-per-USD.
 */

const DEFAULT_QUOTA_PER_UNIT = 500_000
const UNLIMITED_HARD_LIMIT_USD = 100_000_000
const USER_ID_PATTERN = /^\d{1,20}$/

export interface NewApiQuotaPolicy {
  quotaPerUnit: number
  currency: 'CNY' | 'USD'
  /** Multiplier applied after converting quota to USD (1 for USD, `usd_exchange_rate` for CNY). */
  usdRate: number
}

export const DEFAULT_NEW_API_POLICY: NewApiQuotaPolicy = {
  quotaPerUnit: DEFAULT_QUOTA_PER_UNIT,
  currency: 'USD',
  usdRate: 1,
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function isFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

/**
 * Instance base URL for New API endpoints: keeps a sub-path deployment prefix
 * (e.g. `https://host/newapi`), strips trailing slashes and a trailing `/v1`, and
 * refuses official OpenAI so access tokens can never go there.
 */
function siteBase(baseUrl: string | undefined): string {
  if (baseUrl === undefined || baseUrl.trim() === '') {
    throw new SourceError('config', 'New API requires the endpoint of your instance')
  }
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    throw new SourceError('config', 'Invalid New API endpoint URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new SourceError('config', 'New API endpoint must use HTTP(S)')
  }
  if (url.hostname.replace(/\.$/, '') === 'api.openai.com') {
    throw new SourceError('config', 'Official OpenAI endpoints are not a New API source')
  }
  // Rebuild from origin + normalized pathname only: drops userinfo, query, and hash
  // so pasted console URLs like `.../v1?tab=1#/console` cannot misroute the path.
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '')
  return `${url.origin}${path}`
}

/**
 * Narrow auth-only patterns for New API's HTTP-200 `{ success: false, message }`
 * envelope (e.g. "未登录" / unauthorized). Matched ONLY to pick the failure kind
 * and the Bearer retry; the server message itself is never echoed.
 */
function isAuthEnvelopeMessage(value: unknown): boolean {
  if (typeof value !== 'string') return false
  return /未登录|登录已过期|无权进行此操作|unauthorized|invalid access token|access token is invalid|authentication required/i.test(value)
}

export function parseNewApiStatusPolicy(payload: unknown): NewApiQuotaPolicy {
  const root = asRecord(payload)
  if (root === undefined || root.success === false) {
    throw new SourceError('parse', 'Invalid New API status response')
  }
  const data = asRecord(root.data) ?? root
  const rawUnit = isFiniteNumber(data.quota_per_unit)
  const quotaPerUnit = rawUnit !== undefined && rawUnit > 0 ? rawUnit : DEFAULT_QUOTA_PER_UNIT
  const displayType = data.quota_display_type
  if (displayType === undefined || displayType === 'USD') {
    return { quotaPerUnit, currency: 'USD', usdRate: 1 }
  }
  if (displayType === 'CNY') {
    const rawRate = isFiniteNumber(data.usd_exchange_rate)
    if (rawRate === undefined || rawRate <= 0) {
      // Never multiply USD-denominated quota by 1 and label it CNY.
      throw new SourceError('parse', 'New API CNY status is missing a valid usd_exchange_rate')
    }
    return { quotaPerUnit, currency: 'CNY', usdRate: rawRate }
  }
  // CUSTOM / TOKENS / unknown display modes are never guessed as USD.
  throw new SourceError('parse', 'Unsupported New API quota_display_type')
}

/** Pure parser for `/api/user/self` account wallet given a site's unit policy. */
export function parseNewApiAccount(
  payload: unknown,
  policy: NewApiQuotaPolicy = DEFAULT_NEW_API_POLICY,
): UsageReading {
  const root = asRecord(payload)
  if (root === undefined) throw new SourceError('parse', 'New API user response is not a JSON object')
  if (root.success === false) {
    const authFailure = isAuthEnvelopeMessage(root.message ?? root.msg)
    throw new SourceError(authFailure ? 'auth' : 'http', authFailure ? 'New API access token rejected' : 'New API account query returned an error')
  }
  const data = asRecord(root.data) ?? root
  const quota = isFiniteNumber(data.quota)
  if (quota === undefined) throw new SourceError('parse', 'New API user response is missing quota')
  const amount = (quota / policy.quotaPerUnit) * policy.usdRate
  if (!Number.isFinite(amount)) throw new SourceError('parse', 'New API account balance is not finite')
  return { balances: [{ amount, currency: policy.currency }], windows: [] }
}

/** Pure merger for the two billing payloads of one inference key. */
export function parseNewApiToken(subscriptionPayload: unknown, usagePayload: unknown): UsageReading {
  const subscription = asRecord(subscriptionPayload)
  const usage = asRecord(usagePayload)
  if (subscription === undefined || usage === undefined) {
    throw new SourceError('parse', 'New API billing responses must be JSON objects')
  }
  const envelopeMessage = subscription.message ?? subscription.msg ?? usage.message ?? usage.msg
  if (subscription.success === false || usage.success === false || subscription.error != null || usage.error != null) {
    if (isAuthEnvelopeMessage(envelopeMessage)) throw new SourceError('auth', 'New API key rejected')
    throw new SourceError('http', 'New API billing query returned an error')
  }
  const hardLimit = isFiniteNumber(subscription.hard_limit_usd)
  const totalUsageCents = isFiniteNumber(usage.total_usage)
  if (hardLimit === undefined || totalUsageCents === undefined) {
    throw new SourceError('parse', 'New API billing response is missing hard_limit_usd or total_usage')
  }
  // New API reports billing `total_usage` in cents of a dollar (1/100 USD).
  const used = totalUsageCents / 100
  if (!Number.isFinite(used)) throw new SourceError('parse', 'New API key usage is not finite')

  if (hardLimit >= UNLIMITED_HARD_LIMIT_USD) {
    return { balances: [], windows: [], tokenUsage: { amount: used, currency: 'USD' } }
  }
  return { balances: [{ amount: hardLimit - used, currency: 'USD' }], windows: [] }
}

function userRequest(base: string, accessToken: string, userId: string, bearer: boolean): UsageRequest {
  return {
    url: `${base}/api/user/self`,
    headers: {
      authorization: bearer ? `Bearer ${accessToken}` : accessToken,
      'New-Api-User': userId,
      accept: 'application/json',
    },
    redirect: 'error',
  }
}

function billingRequest(base: string, prefix: string, resource: 'subscription' | 'usage', apiKey: string): UsageRequest {
  return {
    url: `${base}${prefix}/dashboard/billing/${resource}`,
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
    },
    redirect: 'error',
  }
}

function ensureActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new SourceError('network', 'request aborted')
}

function isHttp404(error: unknown): boolean {
  return error instanceof SourceError && error.kind === 'http' && error.message === 'HTTP 404'
}

function isAuthFailure(error: unknown): boolean {
  return error instanceof SourceError && error.kind === 'auth'
}

/**
 * Multi-request New API read executed through the host's bounded fetch callback
 * (shared deadline, `redirect: 'error'`, 1 MiB cap, abort propagation, safe JSON
 * errors). Pure payload interpretation lives in the parsers above.
 */
export async function readNewApiUsage(
  input: RequestInput,
  fetchPage: (request: UsageRequest) => Promise<unknown>,
  signal?: AbortSignal,
): Promise<UsageReading> {
  ensureActive(signal)
  try {
    const base = siteBase(input.baseUrl)
    if (input.mode === 'admin') {
      const accessToken = input.apiKey.trim()
      const userId = input.userId?.trim() ?? ''
      if (accessToken === '') throw new SourceError('config', 'New API access token is required for admin mode')
      if (!USER_ID_PATTERN.test(userId)) throw new SourceError('config', 'New API user ID must be digits')

      // Currency and unit calibration is mandatory: never guess USD on failure,
      // which would turn a CNY wallet into a wrong-currency "successful" reading.
      const statusPayload = await fetchPage({
        url: `${base}/api/status`,
        headers: { accept: 'application/json' },
        redirect: 'error',
      })
      ensureActive(signal)
      const policy = parseNewApiStatusPolicy(statusPayload)

      try {
        const payload = await fetchPage(userRequest(base, accessToken, userId, false))
        ensureActive(signal)
        return parseNewApiAccount(payload, policy)
      } catch (error) {
        ensureActive(signal)
        // Some forks expect `Bearer ` while official New API trims both forms;
        // retry once with the Bearer spelling only on an auth rejection.
        if (!isAuthFailure(error)) throw error
      }
      const retryPayload = await fetchPage(userRequest(base, accessToken, userId, true))
      ensureActive(signal)
      return parseNewApiAccount(retryPayload, policy)
    }

    // Inference-key mode: try root billing mount first, then `/v1` mount on 404.
    for (const prefix of ['', '/v1'] as const) {
      ensureActive(signal)
      try {
        const subscription = await fetchPage(billingRequest(base, prefix, 'subscription', input.apiKey))
        ensureActive(signal)
        const usage = await fetchPage(billingRequest(base, prefix, 'usage', input.apiKey))
        ensureActive(signal)
        return parseNewApiToken(subscription, usage)
      } catch (error) {
        ensureActive(signal)
        if (!isHttp404(error) || prefix === '/v1') throw error
      }
    }
    throw new SourceError('http', 'New API billing endpoint not found')
  } catch (error) {
    ensureActive(signal)
    if (error instanceof SourceError) throw error
    throw new SourceError('network', 'New API request failed')
  }
}

export const newapi: UsageSource = {
  id: 'newapi',
  displayName: 'New API',
  modes: ['api', 'admin'],
  requiresBaseUrl: true,
  adminEditableBaseUrl: true,
  adminRequiresUserId: true,
  credentialRefs: mode => (mode === 'admin' ? [] : ['NEW_API_API_KEY']),
  defaultBaseUrl: () => undefined,

  request(input: RequestInput): UsageRequest {
    const base = siteBase(input.baseUrl)
    if (input.mode === 'admin') {
      const userId = input.userId?.trim() ?? ''
      if (!USER_ID_PATTERN.test(userId)) throw new SourceError('config', 'New API user ID must be digits')
      return userRequest(base, input.apiKey, userId, false)
    }
    return billingRequest(base, '', 'subscription', input.apiKey)
  },

  parse(payload: unknown, mode: UsageMode, _input?: RequestInput): UsageReading {
    if (mode === 'admin') return parseNewApiAccount(payload, DEFAULT_NEW_API_POLICY)
    const root = asRecord(payload)
    if (root === undefined || !('subscription' in root) || !('usage' in root)) {
      throw new SourceError('parse', 'New API key mode expects combined subscription and usage payloads')
    }
    return parseNewApiToken(root.subscription, root.usage)
  },
}
