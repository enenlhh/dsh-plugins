import type { UsageMode, UsageReading } from '../../shared/types.ts'
import { clampPercent, normalizeResetAt } from './normalize.ts'
import { SourceError, type RequestInput, type UsageRequest, type UsageSource } from './types.ts'

const PAYG_BASE_URL = 'https://api.xiaomimimo.com'
const TOKEN_PLAN_BASE_URL = 'https://token-plan-cn.xiaomimimo.com'
const BALANCE_PATH = '/v1/platform/balance'
const TOKEN_PLAN_PATH = '/v1/platform/token_plan'

interface PickedBalance {
  amount: number
  currency: string
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

/** Prefer a funded CNY entry, then any funded entry, so unstable array order never flips the display. */
function pickBalance(infos: unknown): PickedBalance | undefined {
  if (!Array.isArray(infos)) return undefined
  const entries: PickedBalance[] = []
  for (const raw of infos) {
    const info = asRecord(raw)
    if (info === undefined) continue
    const total = toNumber(info.total_available)
    const frozen = toNumber(info.frozen_balance) ?? 0
    if (total === undefined) continue
    entries.push({
      amount: total - frozen,
      currency: typeof info.currency === 'string' && info.currency.trim() !== '' ? info.currency.trim().toUpperCase() : 'CNY',
    })
  }
  if (entries.length === 0) return undefined
  const cny = (list: PickedBalance[]): PickedBalance | undefined => list.find(entry => entry.currency === 'CNY')
  const funded = entries.filter(entry => entry.amount > 0)
  return cny(funded) ?? funded[0] ?? cny(entries) ?? entries[0]
}

/**
 * `period.end_at` on the Token Plan endpoint is UTC formatted `YYYY-MM-DD HH:mm:ss`
 * without a timezone marker — appending `Z` prevents `Date.parse` treating it as
 * browser-local time.
 */
function parsePeriodEnd(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?$/.exec(value.trim())
    if (match !== null) {
      const parsed = Date.parse(`${match[1]}T${match[2]}Z`)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return normalizeResetAt(value)
}

function parseTokenPlan(payload: unknown): UsageReading {
  const root = asRecord(payload)
  if (root === undefined) throw new SourceError('parse', 'MiMo Token Plan response is not a JSON object')
  const quota = asRecord(root.quota)
  if (quota === undefined) throw new SourceError('parse', 'MiMo Token Plan response is missing quota')
  const total = toNumber(quota.total_credits)
  if (total === undefined || total <= 0) throw new SourceError('parse', 'MiMo Token Plan quota total must be positive')
  const directUsed = toNumber(quota.used_credits)
  const remaining = toNumber(quota.remaining_credits)
  const used = directUsed ?? (remaining === undefined ? undefined : total - remaining)
  if (used === undefined) throw new SourceError('parse', 'MiMo Token Plan response is missing used or remaining credits')
  const period = asRecord(root.period)
  const resetsAt = parsePeriodEnd(period?.end_at)
  return {
    balances: [],
    windows: [{ id: 'credits', usedPercent: clampPercent((used / total) * 100), ...(resetsAt === undefined ? {} : { resetsAt }) }],
  }
}

/** Xiaomi MiMo balances and Token Plan quota on fixed official hosts. */
export const mimo: UsageSource = {
  id: 'mimo',
  displayName: 'Xiaomi MiMo',
  modes: ['api', 'coding-plan'],
  fixedBaseUrl: true,
  credentialRefs: mode => (mode === 'coding-plan' ? ['MIMO_TOKEN_PLAN_API_KEY'] : ['MIMO_API_KEY', 'XIAOMI_MIMO_API_KEY']),
  defaultBaseUrl: mode => (mode === 'coding-plan' ? TOKEN_PLAN_BASE_URL : PAYG_BASE_URL),

  request(input: RequestInput): UsageRequest {
    const base = input.mode === 'coding-plan' ? TOKEN_PLAN_BASE_URL : PAYG_BASE_URL
    const path = input.mode === 'coding-plan' ? TOKEN_PLAN_PATH : BALANCE_PATH
    return {
      url: `${base}${path}`,
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        accept: 'application/json',
      },
    }
  },

  parse(payload: unknown, mode: UsageMode): UsageReading {
    if (mode === 'coding-plan') return parseTokenPlan(payload)
    const root = asRecord(payload)
    if (root === undefined) throw new SourceError('parse', 'MiMo balance response is not a JSON object')
    const picked = pickBalance(root.balance_infos)
    if (picked === undefined) throw new SourceError('parse', 'MiMo balance response contains no usable balance_infos')
    return { balances: [picked], windows: [] }
  },
}
