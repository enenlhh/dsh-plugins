import type { UsageMode, UsageReading } from '../../shared/types.ts'
import { SourceError, type RequestInput, type UsageRequest, type UsageSource } from './types.ts'

const CN_BASE_URL = 'https://api.siliconflow.cn'
const GLOBAL_BASE_URL = 'https://api.siliconflow.com'
const USER_INFO_PATH = '/v1/user/info'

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
  return originOf(baseUrl) ?? CN_BASE_URL
}

function infoRequest(base: string, apiKey: string): UsageRequest {
  return {
    url: `${base}${USER_INFO_PATH}`,
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
    },
  }
}

function currencyFor(input: RequestInput | undefined, data: Record<string, unknown>): string {
  if (typeof data.currency === 'string' && data.currency.trim() !== '') return data.currency.trim().toUpperCase()
  const origin = originOf(input?.requestUrl ?? input?.baseUrl)
  const host = origin === undefined ? '' : new URL(origin).hostname
  return host === 'api.siliconflow.com' ? 'USD' : 'CNY'
}

/** SiliconFlow pay-as-you-go account balance (`GET /v1/user/info`). */
export const siliconflow: UsageSource = {
  id: 'siliconflow',
  displayName: 'SiliconFlow',
  modes: ['api'],
  credentialRefs: () => ['SILICONFLOW_API_KEY'],
  defaultBaseUrl: () => CN_BASE_URL,

  request(input: RequestInput): UsageRequest {
    return infoRequest(baseOf(input.baseUrl), input.apiKey)
  },

  fallbackRequests(input: RequestInput): readonly UsageRequest[] {
    if (input.pinnedBaseUrl === true) return []
    const primary = baseOf(input.baseUrl)
    if (primary !== CN_BASE_URL && primary !== GLOBAL_BASE_URL) return [] // custom origin: no official mirror fallback
    const mirror = primary === GLOBAL_BASE_URL ? CN_BASE_URL : GLOBAL_BASE_URL
    return [infoRequest(mirror, input.apiKey)]
  },

  parse(payload: unknown, _mode: UsageMode, input?: RequestInput): UsageReading {
    const root = asRecord(payload)
    if (root === undefined) throw new SourceError('parse', 'SiliconFlow user info response is not a JSON object')
    const data = asRecord(root.data)
    if (data === undefined) throw new SourceError('parse', 'SiliconFlow response is missing data')
    const amount = data.totalBalance !== undefined
      ? toNumber(data.totalBalance)
      : toNumber(data.balance)
    if (amount === undefined) throw new SourceError('parse', 'SiliconFlow response carries no usable balance')
    return { balances: [{ amount, currency: currencyFor(input, data) }], windows: [] }
  },
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}
