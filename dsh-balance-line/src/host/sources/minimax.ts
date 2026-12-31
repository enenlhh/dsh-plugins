import type { QuotaWindow, UsageMode, UsageReading } from '../../shared/types.ts'
import { clampPercent, normalizeResetAt } from './normalize.ts'
import { SourceError, type RequestInput, type UsageRequest, type UsageSource } from './types.ts'

const CN_PLAN_BASE = 'https://api.minimaxi.com'
const GLOBAL_PLAN_BASE = 'https://api.minimax.io'
const CN_ADMIN_ORIGIN = 'https://api.minimax.cn'
const GLOBAL_ADMIN_ORIGIN = 'https://api.minimax.io'
const ADMIN_ORIGINS: readonly string[] = [CN_ADMIN_ORIGIN, GLOBAL_ADMIN_ORIGIN]
const PLAN_REMAINS_PATH = '/v1/api/openplatform/coding_plan/remains'
const ADMIN_BALANCE_PATH = '/v1/admin/balance'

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

function hostOf(value: string | undefined): string | undefined {
  const origin = originOf(value)
  return origin === undefined ? undefined : new URL(origin).hostname
}

/**
 * Pay-as-you-go keys (`sk-api-`) answer the coding-plan endpoint with a fake
 * "100% remaining" window whose start is the query instant, so refuse them
 * before any HTTP request is built (Admin balance needs a separate Admin key).
 */
function assertPlanKey(apiKey: string): void {
  if (apiKey.trim().startsWith('sk-api-')) {
    throw new SourceError('config', 'MiniMax pay-as-you-go keys (sk-api-) have no plan quota; use Admin mode with an Admin Key for balance')
  }
}

/**
 * Official endpoint resolution: regional official hosts map to the documented
 * coding-plan host (domestic `api.minimaxi.com`, international `api.minimax.io`).
 * A non-official custom origin is kept as-is so an owner's key is never re-sent
 * to an official host behind their back.
 */
function planTarget(baseUrl: string | undefined): { base: string; mirror?: string } {
  const origin = originOf(baseUrl)
  if (origin === GLOBAL_PLAN_BASE) return { base: GLOBAL_PLAN_BASE, mirror: CN_PLAN_BASE }
  if (origin === undefined || origin === CN_PLAN_BASE || origin === 'https://api.minimax.cn') {
    return { base: CN_PLAN_BASE, mirror: GLOBAL_PLAN_BASE }
  }
  return { base: origin }
}

function planRequest(base: string, apiKey: string): UsageRequest {
  return {
    url: `${base}${PLAN_REMAINS_PATH}`,
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
      'content-type': 'application/json',
    },
  }
}

function adminRequest(input: RequestInput): UsageRequest {
  const origin = originOf(input.baseUrl)
  const base = origin !== undefined && ADMIN_ORIGINS.includes(origin) ? origin : GLOBAL_ADMIN_ORIGIN
  return {
    url: `${base}${ADMIN_BALANCE_PATH}`,
    headers: {
      authorization: `Bearer ${input.apiKey}`,
      accept: 'application/json',
    },
    redirect: 'error',
  }
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function parsePlanWindows(payload: unknown): QuotaWindow[] {
  const root = asRecord(payload)
  if (root === undefined) throw new SourceError('parse', 'MiniMax plan response is not a JSON object')
  const baseResp = asRecord(root.base_resp)
  if (baseResp !== undefined) {
    const statusCode = toNumber(baseResp.status_code)
    if (statusCode !== undefined && statusCode !== 0) {
      // Only the numeric code is reported; server `status_msg` is never echoed.
      throw new SourceError('http', `MiniMax plan API error ${statusCode}`)
    }
  }
  const remains = Array.isArray(root.model_remains) ? root.model_remains : []
  const general = remains
    .map(asRecord)
    .find(item => item?.model_name === 'general')
  if (general === undefined) throw new SourceError('parse', 'MiniMax plan response has no general model quota')

  const windows: QuotaWindow[] = []
  const intervalRemaining = toNumber(general.current_interval_remaining_percent)
  if (intervalRemaining !== undefined) {
    const resetsAt = normalizeResetAt(general.end_time)
    windows.push({
      id: '5h',
      usedPercent: clampPercent(100 - intervalRemaining),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    })
  }

  // current_weekly_status: 1 = active, 2 = exhausted (still report 100% used), 3 = no weekly cap.
  const weeklyStatus = toNumber(general.current_weekly_status)
  const weeklyRemaining = toNumber(general.current_weekly_remaining_percent)
  if ((weeklyStatus === 1 || weeklyStatus === 2) && weeklyRemaining !== undefined) {
    const resetsAt = normalizeResetAt(general.weekly_end_time)
    windows.push({
      id: '7d',
      usedPercent: clampPercent(100 - weeklyRemaining),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    })
  }

  if (windows.length === 0) throw new SourceError('parse', 'MiniMax plan response contains no usable quota window')
  return windows
}

function parseAdminBalance(payload: unknown, input?: RequestInput): UsageReading {
  const root = asRecord(payload)
  if (root === undefined) throw new SourceError('parse', 'MiniMax balance response is not a JSON object')
  const baseResp = asRecord(root.base_resp)
  if (baseResp !== undefined) {
    const statusCode = toNumber(baseResp.status_code)
    if (statusCode !== undefined && statusCode !== 0) {
      throw new SourceError('http', `MiniMax balance API error ${statusCode}`)
    }
  }
  const amount = toNumber(root.available_amount)
  if (amount === undefined) throw new SourceError('parse', 'MiniMax balance response is missing available_amount')
  const currency = typeof root.currency === 'string' && root.currency.trim() !== ''
    ? root.currency.trim().toUpperCase()
    : hostOf(input?.requestUrl ?? input?.baseUrl) === CN_ADMIN_ORIGIN.replace('https://', '') ? 'CNY' : 'USD'
  const toppedUp = toNumber(root.cash_balance)
  const granted = toNumber(root.voucher_balance)
  return {
    balances: [{
      amount,
      currency,
      ...(granted === undefined ? {} : { granted }),
      ...(toppedUp === undefined ? {} : { toppedUp }),
    }],
    windows: [],
  }
}

export const minimax: UsageSource = {
  id: 'minimax',
  displayName: 'MiniMax',
  modes: ['coding-plan', 'admin'],
  credentialRefs: mode => (mode === 'admin' ? [] : ['MINIMAX_API_KEY']),
  defaultBaseUrl: mode => (mode === 'admin' ? GLOBAL_ADMIN_ORIGIN : CN_PLAN_BASE),
  officialOrigins: {
    'coding-plan': ['https://api.minimaxi.com', 'https://api.minimax.cn', 'https://api.minimax.io'],
  },
  adminEditableBaseUrl: true,
  adminOfficialOrigins: ADMIN_ORIGINS,
  // Domestic coding-plan host `api.minimaxi.com` shares the CN account with the
  // admin-balance host `api.minimax.cn`; map it to CN instead of the global host.
  adminOriginMap: { 'https://api.minimaxi.com': CN_ADMIN_ORIGIN },

  request(input: RequestInput): UsageRequest {
    if (input.mode === 'admin') return adminRequest(input)
    assertPlanKey(input.apiKey)
    return planRequest(planTarget(input.baseUrl).base, input.apiKey)
  },

  fallbackRequests(input: RequestInput): readonly UsageRequest[] {
    if (input.mode === 'admin' || input.pinnedBaseUrl === true || input.apiKey.trim().startsWith('sk-api-')) return []
    const target = planTarget(input.baseUrl)
    return target.mirror === undefined ? [] : [planRequest(target.mirror, input.apiKey)]
  },

  parse(payload: unknown, mode: UsageMode, input?: RequestInput): UsageReading {
    if (mode === 'admin') return parseAdminBalance(payload, input)
    return { balances: [], windows: parsePlanWindows(payload) }
  },
}
