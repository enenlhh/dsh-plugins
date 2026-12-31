import type { QuotaWindow, UsageReading } from '../../shared/types.ts'
import { clampPercent, normalizeBaseUrl, toFiniteNumber } from './normalize.ts'
import { SourceError, type RequestInput, type UsageRequest, type UsageSource } from './types.ts'

/**
 * `GET https://openrouter.ai/api/v1/credits` answers `{ "data": { "total_credits": 20,
 * "total_usage": 15.04 } }` and one credit is one USD. The endpoint reports account-wide
 * lifetime totals only: no currency split, no grant wallet and no quota windows, so the
 * reading is the single remaining amount. The account may go negative (OpenRouter then
 * answers 402), and a negative remainder is kept as-is rather than clamped so the status
 * line shows the debt. Older documentation spells the same figures `limit` / `usage` /
 * `limit_remaining`; those shapes are accepted too, and a payload with none of them is a
 * `parse` failure rather than an invented zero. The sibling `GET /api/v1/key` is read as a
 * supplement only for `free_model_daily_requests` (used/limit, resetting at the next UTC
 * midnight); every other field of that response — `creator_user_id`, `workspace_id` and the
 * rest of the account identity — is discarded in the Host and never reaches the reading or
 * RPC. Shape verified against the live API on 2026-12-31.
 *
 * Like every adapter here, this one receives the provider endpoint's ORIGIN as
 * `baseUrl` (`resolveProvider` keeps only `originOf(endpoint)`), so the default base is
 * `https://openrouter.ai` and the path carries the whole `/api/v1` prefix. An explicit
 * endpoint override that still ends in `/api` or `/api/v1` is folded back to the origin
 * first so the prefix is never doubled.
 */
const DEFAULT_BASE_URL = 'https://openrouter.ai'
const CREDITS_PATH = '/api/v1/credits'
const KEY_PATH = '/api/v1/key'
const FREE_WINDOW_ID = 'free-day'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** The origin the credits path hangs off, whether given as origin, `…/api` or `…/api/v1`. */
function creditsOrigin(baseUrl: string | undefined): string {
  const normalized = normalizeBaseUrl(baseUrl) ?? DEFAULT_BASE_URL
  return normalized.replace(/\/api$/i, '')
}

/** Remaining credits from whichever documented spelling the payload carries. */
function remainingCredits(data: Record<string, unknown>): number | undefined {
  const totalCredits = toFiniteNumber(data.total_credits)
  const totalUsage = toFiniteNumber(data.total_usage)
  if (totalCredits !== undefined && totalUsage !== undefined) return totalCredits - totalUsage
  const limitRemaining = toFiniteNumber(data.limit_remaining)
  if (limitRemaining !== undefined) return limitRemaining
  const limit = toFiniteNumber(data.limit)
  const usage = toFiniteNumber(data.usage)
  if (limit !== undefined && usage !== undefined) return limit - usage
  return undefined
}

/** Daily free-model request quota, normalized to a one-day window. */
function freeRequestWindows(payload: unknown, now: number | undefined): QuotaWindow[] {
  const data = asRecord(asRecord(payload)?.data)
  const free = asRecord(data?.free_model_daily_requests)
  const used = toFiniteNumber(free?.used)
  const limit = toFiniteNumber(free?.limit)
  if (free === undefined || used === undefined || limit === undefined || used < 0 || limit <= 0) {
    throw new SourceError('parse', 'OpenRouter key response carries no usable free_model_daily_requests')
  }
  const resetsAt = now !== undefined && Number.isFinite(now)
    ? (Math.floor(now / 86_400_000) + 1) * 86_400_000
    : undefined
  return [{
    id: FREE_WINDOW_ID,
    usedPercent: clampPercent((used / limit) * 100),
    used,
    limit,
    ...(resetsAt === undefined ? {} : { resetsAt }),
  }]
}

/** OpenRouter credits: one bearer token, one account-wide USD remainder. */
export const openrouter: UsageSource = {
  id: 'openrouter',
  displayName: 'OpenRouter',
  modes: ['api'],
  credentialRefs: () => ['OPENROUTER_API_KEY'],
  defaultBaseUrl: () => DEFAULT_BASE_URL,

  request(input: RequestInput): UsageRequest {
    return {
      url: `${creditsOrigin(input.baseUrl)}${CREDITS_PATH}`,
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        accept: 'application/json',
      },
    }
  },

  supplements(input: RequestInput) {
    return [{
      request: {
        url: `${creditsOrigin(input.baseUrl)}${KEY_PATH}`,
        headers: {
          authorization: `Bearer ${input.apiKey}`,
          accept: 'application/json',
        },
      },
      parse: (payload: unknown, _mode, requestInput) => ({
        balances: [],
        windows: freeRequestWindows(payload, requestInput?.now),
      }),
    }]
  },

  parse(payload: unknown): UsageReading {
    const data = asRecord(asRecord(payload)?.data)
    const remaining = data === undefined ? undefined : remainingCredits(data)
    if (remaining === undefined || !Number.isFinite(remaining)) {
      throw new SourceError('parse', 'OpenRouter credits response carries no usable total_credits / total_usage')
    }
    return { balances: [{ amount: remaining, currency: 'USD' }], windows: [] }
  },
}
