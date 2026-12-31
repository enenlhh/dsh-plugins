import type { UsageReading } from '../../shared/types.ts'
import { normalizeBaseUrl, toFiniteNumber } from './normalize.ts'
import { SourceError, type RequestInput, type UsageRequest, type UsageSource } from './types.ts'

/**
 * `GET https://openrouter.ai/api/v1/credits` answers `{ "data": { "total_credits": 20,
 * "total_usage": 15.04 } }` and one credit is one USD. The endpoint reports account-wide
 * lifetime totals only: no currency split, no grant wallet and no quota windows, so the
 * reading is the single remaining amount. The account may go negative (OpenRouter then
 * answers 402), and a negative remainder is kept as-is rather than clamped so the status
 * line shows the debt. Older documentation spells the same figures `limit` / `usage` /
 * `limit_remaining`; those shapes are accepted too, and a payload with none of them is a
 * `parse` failure rather than an invented zero. The sibling `GET /api/v1/key` also carries
 * `free_model_daily_requests` but exposes account identity, so it is deliberately not read
 * (see docs/backlog.md). Shape verified against the live API on 2026-12-31.
 *
 * Like every adapter here, this one receives the provider endpoint's ORIGIN as
 * `baseUrl` (`resolveProvider` keeps only `originOf(endpoint)`), so the default base is
 * `https://openrouter.ai` and the path carries the whole `/api/v1` prefix. An explicit
 * endpoint override that still ends in `/api` or `/api/v1` is folded back to the origin
 * first so the prefix is never doubled.
 */
const DEFAULT_BASE_URL = 'https://openrouter.ai'
const CREDITS_PATH = '/api/v1/credits'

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

  parse(payload: unknown): UsageReading {
    const data = asRecord(asRecord(payload)?.data)
    const remaining = data === undefined ? undefined : remainingCredits(data)
    if (remaining === undefined || !Number.isFinite(remaining)) {
      throw new SourceError('parse', 'OpenRouter credits response carries no usable total_credits / total_usage')
    }
    return { balances: [{ amount: remaining, currency: 'USD' }], windows: [] }
  },
}
