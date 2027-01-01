import type { UsageMode, UsageReading } from '../shared/types.ts'
import type { ResolvedTargetCredential } from './refresh.ts'
import { readOpenAICosts } from './sources/openai.ts'
import { readNewApiUsage } from './sources/newapi.ts'
import type { RequestInput, SourceFailureKind, UsageRequest, UsageSource } from './sources/types.ts'
import { SourceError } from './sources/types.ts'
import type { UsageTarget } from './targets.ts'

/** The part of `fetch` we depend on, so tests never touch the network. */
export interface HttpResponseLike {
  ok: boolean
  status: number
  headers?: { get(name: string): string | null }
  body?: ReadableStream<Uint8Array> | null
  arrayBuffer(): Promise<ArrayBuffer>
  json?(): Promise<unknown>
}

export interface FetchLike {
  (url: string, init: { headers: Record<string, string>; method?: string; body?: string; signal?: AbortSignal; redirect?: 'error' }): Promise<HttpResponseLike>
}

export interface ReaderDeps {
  fetch: FetchLike
  /** Reporting clock, captured once per read and shared by every costs page. */
  now?: () => number
  /** Hard timeout for one provider call. `0` disables only the timeout. */
  timeoutMs?: number
  /** The store lifetime that owns this reading, including any mirror attempts. */
  signal?: AbortSignal
}

export interface ReadInput {
  source: UsageSource
  mode: UsageMode
  apiKey: string
  /** Second half of a signed credential pair; absent for bearer-token sources. */
  secret?: string
  baseUrl?: string
  /** True when the endpoint is the user's explicit choice, so no mirror is tried. */
  pinnedBaseUrl?: boolean
  /** Non-secret user ID paired with an admin credential (New API). */
  userId?: string
  /** Optional source sub-variant passed through to `RequestInput`. */
  variant?: string
}

/** A hung billing endpoint must not wedge the plugin's refresh loop. */
export const DEFAULT_TIMEOUT_MS = 15_000

/** Refuse oversized billing responses before parsing them into memory. */
export const MAX_RESPONSE_BYTES = 1_048_576

/**
 * A rejected key and a broken endpoint need different copy in the UI, so HTTP
 * statuses are classified rather than collapsed into one "failed" bucket.
 */
export function failureKindForStatus(status: number): SourceFailureKind {
  if (status === 401 || status === 403) return 'auth'
  return 'http'
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * The whole network path for one reading: ask the adapter for a request, send it,
 * decode JSON, hand the payload back to the adapter's pure parser, and translate
 * every failure into a `SourceError` the UI knows how to phrase.
 */
export async function readUsage(input: ReadInput, deps: ReaderDeps): Promise<UsageReading> {
  ensureActive(deps.signal)
  const requestInput = {
    mode: input.mode,
    apiKey: input.apiKey,
    now: deps.now?.() ?? Date.now(),
    ...(input.secret === undefined ? {} : { secret: input.secret }),
    ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }),
    ...(input.pinnedBaseUrl === true ? { pinnedBaseUrl: true } : {}),
    ...(input.userId === undefined ? {} : { userId: input.userId }),
    ...(input.variant === undefined ? {} : { variant: input.variant }),
  }
  if ((input.source.id === 'openai' && input.mode === 'admin') || input.source.id === 'newapi') {
    const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : undefined
    const fetchPage = async (request: UsageRequest): Promise<unknown> => {
      ensureActive(deps.signal)
      const remaining = deadline === undefined ? 0 : deadline - Date.now()
      if (deadline !== undefined && remaining <= 0) throw new SourceError('network', 'request timed out')
      const payload = await fetchPayload(request, { ...deps, timeoutMs: remaining })
      ensureActive(deps.signal)
      if (deadline !== undefined && Date.now() >= deadline) throw new SourceError('network', 'request timed out')
      return payload
    }
    const reading = input.source.id === 'newapi'
      ? await readNewApiUsage(requestInput, fetchPage, deps.signal)
      : await readOpenAICosts(requestInput, fetchPage, deps.signal)
    ensureActive(deps.signal)
    if (deadline !== undefined && Date.now() >= deadline) throw new SourceError('network', 'request timed out')
    return reading
  }
  const candidates = [input.source.request(requestInput), ...(input.source.fallbackRequests?.(requestInput) ?? [])]

  const failures: SourceError[] = []
  for (const [index, request] of candidates.entries()) {
    ensureActive(deps.signal)
    try {
      const payload = await fetchPayload(request, deps)
      ensureActive(deps.signal)
      const reading = input.source.parse(payload, input.mode, { ...requestInput, requestUrl: request.url })
      return await mergeSupplements(reading, input.source, requestInput, deps)
    } catch (error) {
      ensureActive(deps.signal)
      const failure = toSourceError(error)
      failures.push(failure)
      if (index === candidates.length - 1) break
    }
  }

  // Report the most actionable failure: an endpoint that answered (auth/parse/http)
  // says more than one that was simply unreachable.
  throw failures.find(failure => failure.kind !== 'network') ?? failures[0] ?? new SourceError('network', 'no endpoint tried')
}

async function mergeSupplements(
  reading: UsageReading,
  source: UsageSource,
  requestInput: RequestInput,
  deps: ReaderDeps,
): Promise<UsageReading> {
  const supplements = source.supplements?.(requestInput) ?? []
  if (supplements.length === 0) return reading
  const merged: UsageReading = {
    ...reading,
    balances: [...reading.balances],
    windows: [...reading.windows],
  }
  for (const supplement of supplements) {
    ensureActive(deps.signal)
    try {
      const payload = await fetchPayload(supplement.request, deps)
      ensureActive(deps.signal)
      const extra = supplement.parse(payload, requestInput.mode, { ...requestInput, requestUrl: supplement.request.url })
      merged.balances.push(...(extra.balances ?? []))
      merged.windows.push(...(extra.windows ?? []))
      if (merged.currentMonthSpend === undefined && extra.currentMonthSpend !== undefined) {
        merged.currentMonthSpend = extra.currentMonthSpend
      }
    } catch (error) {
      ensureActive(deps.signal)
      // A supplement is secondary: keep the primary reading when it fails or is unusable.
    }
  }
  return merged
}

function toSourceError(error: unknown): SourceError {
  return error instanceof SourceError ? error : new SourceError('network', messageOf(error))
}

function ensureActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new SourceError('network', 'request aborted')
}

/** Consume fetch's decoded bytes incrementally, including chunked and compressed responses. */
async function readBody(response: HttpResponseLike, signal?: AbortSignal): Promise<string> {
  const decoder = new TextDecoder()
  const tooLarge = () => new SourceError('parse', 'Response body too large')
  const length = response.headers?.get('content-length')
  if (length != null && /^\d+$/.test(length.trim()) && Number(length) > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => {})
    throw tooLarge()
  }
  // Legacy test transports expose only an already buffered body.
  if (response.body == null) {
    const bytes = await response.arrayBuffer()
    if (bytes.byteLength > MAX_RESPONSE_BYTES) throw tooLarge()
    return decoder.decode(bytes)
  }

  const reader = response.body.getReader()
  const cancel = (): void => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  let total = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      ensureActive(signal)
      if (done) return text + decoder.decode()
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        cancel()
        throw tooLarge()
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

async function fetchPayload(request: UsageRequest, deps: ReaderDeps): Promise<unknown> {
  ensureActive(deps.signal)
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined
  // Bridge instead of AbortSignal.any, which is absent in Node 20.0–20.2.
  const controller = deps.signal !== undefined && timeout !== undefined ? new AbortController() : undefined
  const abortOwner = (): void => controller?.abort(deps.signal?.reason)
  const abortTimeout = (): void => controller?.abort(timeout?.reason)
  if (controller !== undefined) {
    deps.signal?.addEventListener('abort', abortOwner, { once: true })
    timeout?.addEventListener('abort', abortTimeout, { once: true })
  }
  const signal = controller?.signal ?? deps.signal ?? timeout

  try {
    let response: HttpResponseLike
    try {
      response = await deps.fetch(
        request.url,
        {
          headers: request.headers,
          ...(request.method === undefined ? {} : { method: request.method }),
          ...(request.body === undefined ? {} : { body: request.body }),
          ...(signal === undefined ? {} : { signal }),
          // Never follow redirects for credential-bearing balance requests,
          // regardless of what an adapter declared.
          redirect: 'error',
        },
      )
    } catch (error) {
      throw new SourceError('network', messageOf(error))
    }

    ensureActive(deps.signal)
    ensureActive(signal)
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw new SourceError(failureKindForStatus(response.status), `HTTP ${response.status}`)
    }

    let text: string
    try {
      text = await readBody(response, signal)
    } catch (error) {
      ensureActive(deps.signal)
      ensureActive(signal)
      throw toSourceError(error)
    }
    ensureActive(deps.signal)
    ensureActive(signal)
    try {
      return JSON.parse(text) as unknown
    } catch {
      // V8 JSON parse errors quote ~10 characters of the response body; never
      // surface that message because those characters may be key material.
      throw new SourceError('parse', 'Invalid JSON response')
    }
  } finally {
    deps.signal?.removeEventListener('abort', abortOwner)
    timeout?.removeEventListener('abort', abortTimeout)
  }
}

/** Adapt `readUsage` to the shape `BalanceLineStore` expects. */
export function createTargetReader(deps: ReaderDeps) {
  return (target: UsageTarget, credentials: ResolvedTargetCredential, source: UsageSource, signal?: AbortSignal): Promise<UsageReading> =>
    readUsage(
      {
        source,
        mode: target.mode,
        apiKey: credentials.apiKey,
        ...(credentials.secret === undefined ? {} : { secret: credentials.secret.value }),
        ...(credentials.baseUrl === undefined ? {} : { baseUrl: credentials.baseUrl }),
        ...(credentials.baseUrlPinned === true ? { pinnedBaseUrl: true } : {}),
        ...(target.userId === undefined ? {} : { userId: target.userId }),
        ...(target.variant === undefined ? {} : { variant: target.variant }),
      },
      signal === undefined ? deps : { ...deps, signal },
    )
}
