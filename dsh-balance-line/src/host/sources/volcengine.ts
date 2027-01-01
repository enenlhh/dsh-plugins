import { createHash, createHmac } from 'node:crypto'

import type { BalanceAmount, QuotaWindow, UsageMode, UsageReading } from '../../shared/types.ts'
import { clampPercent, normalizeResetAt, toFiniteNumber } from './normalize.ts'
import { SourceError, type RequestInput, type UsageRequest, type UsageSource } from './types.ts'

/**
 * Volcengine (火山引擎) account balance and Ark plan quota windows.
 *
 * Authentication uses a signed **Access Key / Secret Key pair** (console IAM keys),
 * never the Ark inference key (`VOLCES_API_KEY`), for both modes:
 *
 * - `api` (balance): signed GET on the Billing OpenAPI
 *     `https://billing.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01`
 *   (`Result.{AvailableBalance, CashBalance, ...}`; signing omits `content-type` as
 *   a GET has no body).
 * - `coding-plan` (Coding Plan or Agent Plan quota windows): signed POST on the
 *   control-plane OpenAPI gateway `https://open.volcengineapi.com` (never a relay
 *   or model endpoint), service `ark`, body `'{}'`, `content-type: application/json`:
 *     - `variant: 'coding'` (default) → `Action=GetCodingPlanUsage`, reading
 *       `Result.QuotaUsage[]` (`Level` session/weekly/monthly, `Percent` is **used**
 *       percent 0..100, `ResetTimestamp` is Unix **seconds**).
 *     - `variant: 'agent'` → `Action=GetAFPUsage`, reading `Result` buckets
 *       `AFPFiveHour` / `AFPWeekly` / `AFPMonthly` (`AFPDaily` is not an Ark console
 *       window and is skipped). Both `{Quota, Used, ResetTime(ms)}` and
 *       `{Percent, ResetTimestamp}` / `{Used, Total}` shapes are accepted.
 *
 * V4 signing rules verified against `volc-sdk-golang` (`base.GetSignRequest`)
 * known-answer vectors (see tests/sources/volcengine.test.ts):
 *   - canonical headers & SignedHeaders sorted: `content-type;host;x-content-sha256;x-date`
 *   - algorithm `HMAC-SHA256` (no AWS4 prefix), scope ending `/request`, SK used bare
 *   - canonical query sorted by key and RFC 3986 percent-encoded; query and URL match
 */

const HOST = 'billing.volcengineapi.com'
const SERVICE = 'billing'
const REGION = 'cn-north-1'
const VERSION = '2022-01-01'
const ACTION = 'QueryBalanceAcct'
const SIGNED_HEADERS = 'host;x-content-sha256;x-date'

const PLAN_HOST = 'open.volcengineapi.com'
const PLAN_SERVICE = 'ark'
const PLAN_VERSION = '2024-01-01'
/** Ark Coding Plan and Agent Plan control-plane default region. */
const PLAN_REGION = 'cn-beijing'
const PLAN_CONTENT_TYPE = 'application/json'
const PLAN_BODY = '{}'
const PLAN_SIGNED_HEADERS = 'content-type;host;x-content-sha256;x-date'

const PLAN_WINDOW_RANK: Record<string, number> = { '5h': 0, '7d': 1, '30d': 2 }

function hmacSha256(key: Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex')
}

/** RFC 3986 unreserved-only percent encoding over UTF-8 bytes. Exported for direct vector tests. */
export function uriEncode(input: string): string {
  let out = ''
  for (const byte of Buffer.from(input, 'utf8')) {
    const unreserved =
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2d || byte === 0x5f || byte === 0x2e || byte === 0x7e
    out += unreserved ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return out
}

/** `2026-11-20T13:31:54.000Z` -> `20261120T133154Z` */
function xDateOf(now: number): string {
  return `${new Date(now).toISOString().replace(/[:-]/g, '').slice(0, 15)}Z`
}

function canonicalQuery(params: Array<[string, string]>): string {
  return [...params]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${uriEncode(key)}=${uriEncode(value)}`)
    .join('&')
}

export interface SignedBalanceRequest {
  /** Canonical query string; sent in the URL and used verbatim for signing. */
  query: string
  headers: Record<string, string>
}

/**
 * Build the signed GET for `QueryBalanceAcct`.
 *
 * `now` is injected rather than read from the clock so tests pin the signature
 * output; the request would otherwise differ on every run.
 */
export function signBalanceRequest(accessKey: string, secretKey: string, now: number): SignedBalanceRequest {
  const xDate = xDateOf(now)
  const shortDate = xDate.slice(0, 8)
  const payloadHash = sha256Hex('')
  const query = canonicalQuery([['Action', ACTION], ['Version', VERSION]])
  const canonicalHeaders = `host:${HOST}\nx-content-sha256:${payloadHash}\nx-date:${xDate}\n`
  const canonicalRequest = ['GET', '/', query, canonicalHeaders, SIGNED_HEADERS, payloadHash].join('\n')
  const credentialScope = `${shortDate}/${REGION}/${SERVICE}/request`
  const stringToSign = ['HMAC-SHA256', xDate, credentialScope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmacSha256(Buffer.from(secretKey, 'utf8'), shortDate)
  const kRegion = hmacSha256(kDate, REGION)
  const kService = hmacSha256(kRegion, SERVICE)
  const kSigning = hmacSha256(kService, 'request')
  const signature = hmacSha256(kSigning, stringToSign).toString('hex')
  return {
    query,
    headers: {
      host: HOST,
      'x-date': xDate,
      'x-content-sha256': payloadHash,
      authorization: `HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${SIGNED_HEADERS}, Signature=${signature}`,
    },
  }
}

export interface SignedPlanRequest {
  url: string
  body: string
  headers: Record<string, string>
}

/**
 * Build the signed POST for Ark plan quota (`GetCodingPlanUsage` or `GetAFPUsage`)
 * on the fixed control-plane host `open.volcengineapi.com`.
 */
export function signPlanRequest(
  accessKey: string,
  secretKey: string,
  region: string,
  action: 'GetCodingPlanUsage' | 'GetAFPUsage',
  now: number,
): SignedPlanRequest {
  const xDate = xDateOf(now)
  const shortDate = xDate.slice(0, 8)
  const payloadHash = sha256Hex(PLAN_BODY)
  const query = canonicalQuery([['Action', action], ['Version', PLAN_VERSION]])
  const canonicalHeaders =
    `content-type:${PLAN_CONTENT_TYPE}\n` +
    `host:${PLAN_HOST}\n` +
    `x-content-sha256:${payloadHash}\n` +
    `x-date:${xDate}\n`
  const canonicalRequest = ['POST', '/', query, canonicalHeaders, PLAN_SIGNED_HEADERS, payloadHash].join('\n')
  const credentialScope = `${shortDate}/${region}/${PLAN_SERVICE}/request`
  const stringToSign = ['HMAC-SHA256', xDate, credentialScope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmacSha256(Buffer.from(secretKey, 'utf8'), shortDate)
  const kRegion = hmacSha256(kDate, region)
  const kService = hmacSha256(kRegion, PLAN_SERVICE)
  const kSigning = hmacSha256(kService, 'request')
  const signature = hmacSha256(kSigning, stringToSign).toString('hex')
  return {
    url: `https://${PLAN_HOST}/?${query}`,
    body: PLAN_BODY,
    headers: {
      host: PLAN_HOST,
      'content-type': PLAN_CONTENT_TYPE,
      'x-date': xDate,
      'x-content-sha256': payloadHash,
      accept: 'application/json',
      authorization: `HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${PLAN_SIGNED_HEADERS}, Signature=${signature}`,
    },
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Error codes that mean "this AK/SK pair is wrong", not "the endpoint failed". */
const AUTH_CODES = /auth|signature|accessdenied|forbidden|credential|accesskey|unauthorized|denied/i

/** Throws on a Volcengine OpenAPI error envelope without ever echoing server `Message`. */
function throwOnEnvelopeError(root: Record<string, unknown>, includeTopLevelError: boolean): void {
  const envelope = asRecord(asRecord(root.ResponseMetadata)?.Error) ?? (includeTopLevelError ? asRecord(root.Error) : undefined)
  if (envelope === undefined) return
  const rawCode = envelope.Code
  if (typeof rawCode === 'string' && rawCode.trim() !== '') {
    // Never echo server `Message` into RPC errors: it can quote request fields.
    // Only carry a bounded, whitelist-validated error code.
    const code = /^[A-Za-z0-9._-]{1,64}$/.test(rawCode.trim()) ? rawCode.trim() : 'Error'
    const kind = AUTH_CODES.test(code) ? 'auth' : 'http'
    throw new SourceError(kind, `volcengine ${code}`)
  }
}

function parseBalance(payload: unknown): UsageReading {
  const root = asRecord(payload)
  if (root === undefined) throw new SourceError('parse', 'volcengine balance response is not a JSON object')
  throwOnEnvelopeError(root, false)

  const result = asRecord(root.Result) ?? root
  const available = toFiniteNumber(result.AvailableBalance)
  const cash = toFiniteNumber(result.CashBalance)
  const amount = available ?? cash
  if (amount === undefined) {
    throw new SourceError('parse', 'volcengine balance response contains no Result.AvailableBalance')
  }
  const currency = typeof result.Currency === 'string' && result.Currency.trim() !== '' ? result.Currency.trim() : 'CNY'
  const balance: BalanceAmount = { amount, currency }
  if (cash !== undefined && cash !== amount) balance.toppedUp = cash
  return { balances: [balance], windows: [] }
}

function sortedWindows(found: Map<string, QuotaWindow>): QuotaWindow[] {
  return [...found.values()].sort((a, b) => (PLAN_WINDOW_RANK[a.id] ?? 99) - (PLAN_WINDOW_RANK[b.id] ?? 99))
}

/** Coding Plan `Level` names -> our canonical window ids (`daily` and unknown levels are skipped). */
function codingLevelId(level: unknown): string | undefined {
  if (typeof level !== 'string') return undefined
  const key = level.trim().toLowerCase()
  if (key === 'session' || key === '5h') return '5h'
  if (key === 'weekly') return '7d'
  if (key === 'monthly' || key === 'month') return '30d'
  return undefined
}

function parseCodingPlanWindows(result: Record<string, unknown>): QuotaWindow[] {
  const items = Array.isArray(result.QuotaUsage) ? result.QuotaUsage : []
  const found = new Map<string, QuotaWindow>()
  for (const raw of items) {
    const item = asRecord(raw)
    if (item === undefined) continue
    const id = codingLevelId(item.Level)
    if (id === undefined || found.has(id)) continue
    // `Percent` is already 0..100 used (0.5 means 0.5%, not 50%): never use normalizePercent.
    const percent = toFiniteNumber(item.Percent)
    if (percent === undefined || percent < 0) continue
    const resetsAt = normalizeResetAt(item.ResetTimestamp) // epoch seconds -> normalizeResetAt ms
    found.set(id, { id, usedPercent: clampPercent(percent), ...(resetsAt === undefined ? {} : { resetsAt }) })
  }
  return sortedWindows(found)
}

function parseAgentBucket(value: unknown): Omit<QuotaWindow, 'id'> | undefined {
  const bucket = asRecord(value)
  if (bucket === undefined) return undefined
  // Only an explicit numeric quota <= 0 marks a tier as absent. Missing, null,
  // blank or non-numeric capacity values never discard a valid Percent.
  const rawCapacity = bucket.Quota ?? bucket.Total
  const limit = toFiniteNumber(rawCapacity)
  if (limit !== undefined && limit <= 0) return undefined
  let usedPercent: number | undefined
  const percent = toFiniteNumber(bucket.Percent)
  if (percent !== undefined && percent >= 0) {
    usedPercent = clampPercent(percent)
  } else {
    const used = toFiniteNumber(bucket.Used)
    if (used === undefined || used < 0 || limit === undefined) return undefined
    usedPercent = clampPercent((used / limit) * 100)
  }
  const resetsAt = normalizeResetAt(bucket.ResetTime) ?? normalizeResetAt(bucket.ResetTimestamp)
  return { usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) }
}

function parseAgentPlanWindows(result: Record<string, unknown>): QuotaWindow[] {
  const found = new Map<string, QuotaWindow>()
  for (const [field, id] of [['AFPFiveHour', '5h'], ['AFPWeekly', '7d'], ['AFPMonthly', '30d']] as const) {
    const window = parseAgentBucket(result[field])
    if (window !== undefined) found.set(id, { id, ...window })
  }
  return sortedWindows(found)
}

export const volcengine: UsageSource = {
  id: 'volcengine',
  displayName: 'Volcengine 火山引擎',
  modes: ['api', 'coding-plan'],
  /** The Access Key is the primary half; the Secret Key arrives via `secretRefs` in both modes. */
  credentialRefs: () => ['VOLC_ACCESS_KEY'],
  secretRefs: () => ['VOLC_SECRET_KEY'],
  defaultBaseUrl: mode => (mode === 'coding-plan' ? `https://${PLAN_HOST}` : `https://${HOST}`),
  /** Signing is bound to fixed official endpoints; provider/model baseUrl is never a request target. */
  fixedBaseUrl: true,

  request(input: RequestInput): UsageRequest {
    const accessKey = input.apiKey.trim()
    const secretKey = (input.secret ?? '').trim()
    if (accessKey === '' || secretKey === '') {
      throw new SourceError('config', 'volcengine needs an Access Key and Secret Key pair (VOLC_ACCESS_KEY / VOLC_SECRET_KEY)')
    }
    if (input.mode === 'coding-plan') {
      const action = input.variant === 'agent' ? 'GetAFPUsage' : 'GetCodingPlanUsage'
      const signed = signPlanRequest(accessKey, secretKey, PLAN_REGION, action, input.now ?? Date.now())
      return {
        url: signed.url,
        method: 'POST',
        body: signed.body,
        headers: signed.headers,
        redirect: 'error',
      }
    }
    const signed = signBalanceRequest(accessKey, secretKey, input.now ?? Date.now())
    return { url: `https://${HOST}/?${signed.query}`, headers: signed.headers, redirect: 'error' }
  },

  parse(payload: unknown, mode: UsageMode, input?: RequestInput): UsageReading {
    if (mode !== 'coding-plan') return parseBalance(payload)
    const root = asRecord(payload)
    if (root === undefined) throw new SourceError('parse', 'volcengine plan response is not a JSON object')
    throwOnEnvelopeError(root, true)
    const result = asRecord(root.Result) ?? root
    const windows = input?.variant === 'agent' ? parseAgentPlanWindows(result) : parseCodingPlanWindows(result)
    if (windows.length === 0) {
      // A 200 response with no windows usually means this account does not subscribe
      // to this plan; never publish an empty fake-success reading.
      throw new SourceError('parse', input?.variant === 'agent'
        ? 'volcengine Agent Plan response has no usable quota windows (account may not subscribe)'
        : 'volcengine Coding Plan response has no usable quota windows (account may not subscribe)')
    }
    return { balances: [], windows }
  },
}
