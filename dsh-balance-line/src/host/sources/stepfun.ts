import type { QuotaWindow, UsageMode, UsageReading } from '../../shared/types.ts'
import { clampPercent, normalizeResetAt } from './normalize.ts'
import { SourceError, type RequestInput, type UsageRequest, type UsageSource } from './types.ts'

const CN_BASE_URL = 'https://api.stepfun.com'
const GLOBAL_BASE_URL = 'https://api.stepfun.ai'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function originOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  try {
    return new URL(value).origin
  } catch {
    return undefined
  }
}

function baseOf(baseUrl: string | undefined): string {
  const origin = originOf(baseUrl)
  return origin ?? CN_BASE_URL
}

function requestFor(base: string, mode: UsageMode, apiKey: string): UsageRequest {
  const path = mode === 'coding-plan' ? '/step_plan/v1/usage' : '/v1/accounts'
  return {
    url: `${base}${path}`,
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
    },
  }
}

function nonNegative(value: unknown): number | undefined {
  const parsed = toNumber(value)
  return parsed !== undefined && parsed >= 0 ? parsed : undefined
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

/** Step Plan 0..100 `used_percent` is already a percentage (0.5 means 0.5%, not 50%). */
function stepPercent(value: unknown): number | undefined {
  const parsed = toNumber(value)
  return parsed !== undefined && parsed >= 0 && parsed <= 100 ? clampPercent(parsed) : undefined
}

function positiveMs(value: unknown): number | undefined {
  const ms = toNumber(value)
  return ms !== undefined && ms > 0 ? ms : undefined
}

function currencyFor(baseUrl: string | undefined, root: Record<string, unknown>): string {
  if (typeof root.currency === 'string' && root.currency.trim() !== '') return root.currency.trim().toUpperCase()
  const host = hostOf(baseUrl)
  return host === 'api.stepfun.ai' ? 'USD' : 'CNY'
}

function hostOf(value: string | undefined): string | undefined {
  const origin = originOf(value)
  return origin === undefined ? undefined : new URL(origin).hostname
}

function parseAccounts(payload: unknown, input?: RequestInput): UsageReading {
  const root = asRecord(payload)
  if (root === undefined) throw new SourceError('parse', 'StepFun account response is not a JSON object')
  const balance = toNumber(root.balance)
  if (balance === undefined) throw new SourceError('parse', 'StepFun account response is missing balance')
  const toppedUp = toNumber(root.total_cash_balance)
  const granted = toNumber(root.total_voucher_balance)
  return {
    balances: [{
      amount: balance,
      currency: currencyFor(input?.requestUrl ?? input?.baseUrl, root),
      ...(granted === undefined ? {} : { granted }),
      ...(toppedUp === undefined ? {} : { toppedUp }),
    }],
    windows: [],
  }
}

function bucketWindows(buckets: unknown, fallbackReset: number | undefined): QuotaWindow | undefined {
  if (!Array.isArray(buckets)) return undefined
  const aggregate = (type: string) => {
    let total = 0
    let remaining = 0
    let count = 0
    let singlePercent: number | undefined
    let resetMs: number | undefined
    for (const raw of buckets) {
      const entry = asRecord(raw)
      if (entry === undefined || entry.type !== type) continue
      const t = nonNegative(entry.total)
      const r = nonNegative(entry.remaining)
      if (t === undefined || r === undefined) continue
      count += 1
      total += t
      remaining += r
      // Recompute every bucket: >1 bucket must aggregate totals, never keep bucket 1's percent.
      singlePercent = count === 1 ? stepPercent(entry.used_percent) : undefined
      const candidateReset = positiveMs(entry.resets_at_ms) ?? positiveMs(entry.expires_at_ms)
      if (candidateReset !== undefined) resetMs = resetMs === undefined ? candidateReset : Math.min(resetMs, candidateReset)
    }
    return count === 0 ? undefined : { total, remaining, count, singlePercent, resetMs }
  }

  const primary = aggregate('subscription') ?? aggregate('topup')
  if (primary === undefined) return undefined
  const usedPercent = primary.singlePercent ?? (primary.total > 0 ? clampPercent((Math.max(0, primary.total - primary.remaining) / primary.total) * 100) : undefined)
  if (usedPercent === undefined) return undefined
  const resetsAt = primary.resetMs !== undefined
    ? normalizeResetAt(primary.resetMs)
    : fallbackReset !== undefined ? normalizeResetAt(fallbackReset) : undefined
  return { id: 'credits', usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) }
}

function parseStepPlan(payload: unknown): UsageReading {
  const root = asRecord(payload)
  if (root === undefined) throw new SourceError('parse', 'Step Plan usage response is not a JSON object')
  const schemaVersion = root.schema_version === undefined ? 1 : toNumber(root.schema_version)
  if (schemaVersion !== 1) throw new SourceError('parse', 'Unsupported Step Plan schema_version')
  const plan = asRecord(root.plan)
  const quota = asRecord(root.quota)
  if (plan === undefined || quota === undefined) throw new SourceError('parse', 'Step Plan response is missing plan or quota')
  const subscription = asRecord(plan.subscription)
  const subscriptionExpires = positiveMs(subscription?.expires_at_ms)

  if (plan.family === 'coding') {
    const rawWindows = Array.isArray(quota.windows) ? quota.windows : []
    const found = new Map<string, QuotaWindow>()
    for (const [sourceId, id] of [['five_hour', '5h'], ['weekly', '7d']] as const) {
      const entry = rawWindows.map(asRecord).find(item => item?.id === sourceId && item.limited === true)
      if (entry === undefined) continue
      const usedPercent = stepPercent(entry.used_percent)
      if (usedPercent === undefined) continue
      const resetsAt = normalizeResetAt(entry.resets_at_ms)
      found.set(id, { id, usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) })
    }
    const windows = [...found.values()]
    if (windows.length === 0) throw new SourceError('parse', 'Step Plan coding response has no usable quota window')
    return { balances: [], windows }
  }

  if (plan.family === 'token') {
    const window = bucketWindows(quota.credit_buckets, subscriptionExpires)
    if (window === undefined) throw new SourceError('parse', 'Step Plan token response has no usable credit buckets')
    return { balances: [], windows: [window] }
  }

  throw new SourceError('parse', 'Step Plan account has no active plan')
}

export const stepfun: UsageSource = {
  id: 'stepfun',
  displayName: 'StepFun',
  modes: ['api', 'coding-plan'],
  credentialRefs: () => ['STEPFUN_API_KEY'],
  defaultBaseUrl: () => CN_BASE_URL,

  request(input: RequestInput): UsageRequest {
    return requestFor(baseOf(input.baseUrl), input.mode, input.apiKey)
  },

  fallbackRequests(input: RequestInput): readonly UsageRequest[] {
    if (input.pinnedBaseUrl === true) return []
    const primary = baseOf(input.baseUrl)
    if (primary !== CN_BASE_URL && primary !== GLOBAL_BASE_URL) return [] // custom origin: no official mirror fallback
    const mirror = primary === GLOBAL_BASE_URL ? CN_BASE_URL : GLOBAL_BASE_URL
    return [requestFor(mirror, input.mode, input.apiKey)]
  },

  parse(payload: unknown, mode: UsageMode, input?: RequestInput): UsageReading {
    return mode === 'coding-plan' ? parseStepPlan(payload) : parseAccounts(payload, input)
  },
}
