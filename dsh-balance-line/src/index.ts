import { describeAccount, readAccountBalance, resolveAccountCredential, type DeepSeekAccountLike } from './host/deepseek-account.ts'
import { DEFAULT_CONFIG, type BalanceLineConfig } from './shared/config.ts'
import { officialOriginsFor, originOf } from './shared/providers.ts'
import { toSourceCatalog } from './host/catalog.ts'
import { withCredentialFallback, type FallbackDeps } from './host/credential-fallback.ts'
import { describeCredentials, resolveApiKey, resolveSecret, type CredentialLookup } from './host/credentials.ts'
import { providerCredentialRefs, providerEndpointHints, providerKeyEnvs } from './host/provider-refs.ts'
import { createTargetReader, type FetchLike } from './host/read.ts'
import { BalanceLineStore } from './host/refresh.ts'
import { BalanceLineService, BALANCE_LINE_RPC_NAMESPACE, BALANCE_LINE_SERVICE } from './host/service.ts'
import { installBalanceLineSettings, type VolatileLike } from './host/settings.ts'
import { ALL_SOURCES, findSource } from './host/sources/index.ts'
import { resolveTargets, type UsageTarget } from './host/targets.ts'

/**
 * The cordis members this plugin touches, typed structurally so the host half
 * depends on no platform *types*. (`@deepseek-ai/schemastery` is the one platform
 * package it imports at runtime, because the loader validates the exported
 * `Config` through it.)
 */
export interface PluginContextLike {
  get(name: string): unknown
  on(event: string, handler: (...args: unknown[]) => void): () => void
  effect(callback: () => (() => void) | void, label?: string): void
  provide(name: string, value: unknown): void
  /** From the cordis timer plugin (see `inject` below). */
  timeout(callback: () => void, delay: number): () => void
  interval(callback: () => void, delay: number): () => void
}

export interface BalanceLineDeps {
  /** Overridden in tests; production uses the global fetch. */
  fetch?: FetchLike
  now?: () => number
  /**
   * Direct credential fallbacks (environment, credentials file). Tests pass
   * `false` so a unit test can never pick up the developer's real key. Direct
   * fallbacks read `process.env` only when the platform credential service is
   * unavailable or throws.
   */
  credentialFallback?: FallbackDeps | false
  /**
   * The live config reference the loader passes `apply` as its second argument.
   * Absent in tests that do not care about stored configuration.
   */
  config?: VolatileLike<unknown>
}

export const name = 'balance-line'
/** `std:timer` is what provides `ctx.timeout` / `ctx.interval` on DSH 0.4+. */
export const inject = ['std:timer']
/**
 * The plugin's configuration schema. The loader resolves it from this module
 * export (`entry.fiber.runtime.Config`) and validates the row's `config` through
 * it, so it must be re-exported from the entry point — see `host/settings.ts` for
 * why it is a volatile `any`.
 */
export { Config } from './host/settings.ts'

interface LlmRuntimeLike {
  listProviders?(): ReadonlyArray<{ id?: unknown }>
}

interface CredentialsProviderLike {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>
  describe(ref: string): Promise<{ configured: boolean; source?: string; writable: boolean }>
}

/** One profile entry as the config editor addresses it. */
interface ConfigEntryLike {
  options?: { id?: string }
  fiber?: { config?: unknown }
}

/** The shared volatile-reference protocol (`cosmokit.volatile.write`). */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/** Whether a loader config value is a live volatile reference rather than data. */
export function isVolatileRef(value: unknown): value is VolatileLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    VOLATILE_WRITE in value &&
    typeof (value as { get?: unknown }).get === 'function'
  )
}

/**
 * Detach a loader config: volatile fields are live references, and a snapshot is
 * only useful once they are read out. Mirrors the platform's own `plainConfig`,
 * including its refusal to guard against cycles (config cannot contain one).
 */
export function plainConfig(value: unknown): unknown {
  if (isVolatileRef(value)) return plainConfig(value.get())
  if (Array.isArray(value)) return value.map(item => plainConfig(item))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plainConfig(item)]))
  }
  return value
}

/**
 * Another plugin's resolved config, by profile entry id.
 *
 * DSH 0.1 answered this from `settings.get(namespace)`; 0.2 derives every
 * namespace from the entry that owns it, so the resolved value lives on that
 * entry's fiber (the same place the platform's settings service reads it).
 * A host without a config editor degrades to `undefined`, which is what this
 * plugin's provider refinement has always done when a namespace was absent.
 */
function readNamespace(ctx: PluginContextLike, namespace: string): unknown {
  const editor = ctx.get('configEditor') as { entries?(): ReadonlyArray<ConfigEntryLike> } | undefined
  if (typeof editor?.entries !== 'function') return undefined
  try {
    const entry = editor.entries().find(candidate => candidate.options?.id === namespace)
    return entry?.fiber?.config === undefined ? undefined : plainConfig(entry.fiber.config)
  } catch {
    return undefined
  }
}

/**
 * Credential access through the host's credential provider. A provider that is
 * absent or throws counts as "service unavailable" for the fallback wrapper; a
 * normal platform answer (including "not configured") is never overridden.
 * Without fallback, errors degrade to "not configured" rather than crashing a
 * refresh loop.
 */
export function createCredentialLookup(
  ctx: PluginContextLike,
  fallback: FallbackDeps | false = {},
): CredentialLookup {
  const platform: CredentialLookup = {
    resolve: async ref => {
      // Credentials may activate after this timer-only plugin, or be replaced
      // during reload. Resolve the current service instead of caching absence.
      const provider = ctx.get('credentials') as CredentialsProviderLike | undefined
      if (provider === undefined) throw new Error('credentials service unavailable')
      return await provider.resolve(ref)
    },
    describe: async ref => {
      const provider = ctx.get('credentials') as CredentialsProviderLike | undefined
      if (provider === undefined) throw new Error('credentials service unavailable')
      return await provider.describe(ref)
    },
  }

  if (fallback === false) {
    return {
      resolve: async ref => {
        try {
          return await platform.resolve(ref)
        } catch {
          return undefined
        }
      },
      describe: async ref => {
        try {
          return await platform.describe(ref)
        } catch {
          return { configured: false, writable: false }
        }
      },
    }
  }
  return withCredentialFallback(platform, fallback)
}

/**
 * Publish the service under the name the RPC gateway resolves.
 *
 * The binding shape is exact and unforgiving (`dsh-api-gateway`'s `readBinding`):
 *   - `service` must be the service OBJECT itself, not its name;
 *   - `serviceKey` must be the registered name;
 *   - `namespace` must equal the RPC namespace.
 * A mismatch fails every dispatch with `gateway/binding-invalid` — which looks
 * like "the plugin silently returns nothing" from the browser. Non-enumerable so
 * it stays out of any serialization of the service.
 */
export function provideBalanceLine(
  ctx: Pick<PluginContextLike, 'provide'>,
  service: BalanceLineService,
): BalanceLineService {
  Object.defineProperty(service, 'typertRemote', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: {
      service,
      serviceKey: BALANCE_LINE_SERVICE,
      namespace: BALANCE_LINE_RPC_NAMESPACE,
    },
  })
  ctx.provide(BALANCE_LINE_SERVICE, service)
  return service
}

function isTurnEnd(event: unknown): boolean {
  return event !== null && typeof event === 'object' && (event as { type?: unknown }).type === 'turn/end'
}

/** Wire the whole host half; exported so tests can drive it with a fake context. */
export function createBalanceLine(ctx: PluginContextLike, deps: BalanceLineDeps = {}): BalanceLineService {
  const now = deps.now ?? ((): number => Date.now())
  const fetchImpl = deps.fetch ?? (globalThis.fetch as unknown as FetchLike)
  const catalog = toSourceCatalog(ALL_SOURCES)
  const lookup = createCredentialLookup(ctx, deps.credentialFallback ?? {})

  let config: BalanceLineConfig = DEFAULT_CONFIG
  let reconfigure = (): void => {}
  installBalanceLineSettings(ctx, deps.config, next => {
    config = next
    reconfigure()
  })

  /**
   * The plugin's own configuration says nothing about which providers exist, so
   * ask the host's LLM runtime. This is what makes zero configuration work: a
   * provider nobody configured still resolves to its suggested source.
   */
  const providerFacts = (): { ids: string[] | undefined; hints: Record<string, string>; keyEnvs: Record<string, string> } => {
    let ids: string[] | undefined
    try {
      const llm = ctx.get('llm') as LlmRuntimeLike | undefined
      if (typeof llm?.listProviders === 'function') {
        ids = []
        for (const provider of llm.listProviders()) {
          if (typeof provider?.id === 'string' && provider.id !== '') ids.push(provider.id)
        }
      }
    } catch {
      ids = undefined
      // The LLM runtime may not be ready on the first ticks; the next one retries.
    }
    const piAiSettings = readNamespace(ctx, 'llm-pi-ai')
    return { ids, hints: providerEndpointHints(piAiSettings), keyEnvs: providerKeyEnvs(piAiSettings) }
  }

  const targets = (): UsageTarget[] => {
    const { ids, hints, keyEnvs } = providerFacts()
    return resolveTargets(config, { providers: ids, endpointHints: hints, keyEnvs }).map(target => ({
      ...target,
      preferredRefs: providerCredentialRefs({
        sourceId: target.sourceId,
        provider: target.provider,
        // Compare the provider's declared origin against the ACTUAL request origin
        // (for fixedBaseUrl sources `target.baseUrl` is omitted, so pass the source default).
        baseUrl: target.baseUrl ?? findSource(target.sourceId)?.defaultBaseUrl(target.mode),
        mode: target.mode,
        config,
        deepseekSettings: readNamespace(ctx, 'llm-deepseek') ?? readNamespace(ctx, 'llm-deepseek-api-key'),
        piAiSettings: readNamespace(ctx, 'llm-pi-ai'),
      }),
    }))
  }
  const optionsFor = (target: UsageTarget) => {
    const overrideRef = target.apiKeyRef
    if (target.mode === 'admin') return {
      ...(overrideRef === undefined ? {} : { overrideRef }),
      preferredRefs: [],
      allowDefaultRefs: false,
    }
    const sourceEntry = catalog.find(candidate => candidate.id === target.sourceId)
    const endpointOrigin = originOf(target.baseUrl)
    // Default ref names identify a vendor, not a custom endpoint's account.
    // Only built-in origins (including declared regional mirrors) may use them.
    const defaultOrigins = officialOriginsFor(sourceEntry, target.mode)
    return {
      ...(overrideRef === undefined ? {} : { overrideRef }),
      ...(target.secretKeyRef === undefined ? {} : { secretKeyRef: target.secretKeyRef }),
      preferredRefs: target.preferredRefs ?? [],
      allowDefaultRefs: (target.preferredRefs?.length ?? 0) === 0 &&
        (target.baseUrl === undefined || (endpointOrigin !== undefined && defaultOrigins.includes(endpointOrigin))),
    }
  }

  const account = () => ctx.get('deepseekAccount') as DeepSeekAccountLike | undefined
  const httpReader = createTargetReader({ fetch: fetchImpl, now })
  const store = new BalanceLineStore({
    clock: {
      now,
      after: (ms, fn) => ctx.timeout(fn, ms),
      every: (ms, fn) => ctx.interval(fn, ms),
    },
    policy: () => config.refresh,
    targets,
    findSource,
    credentials: {
      resolve: async target => {
        if (target.sourceId === 'deepseek' && target.mode === 'account') return resolveAccountCredential(account())
        const source = findSource(target.sourceId)
        if (source === undefined) return undefined
        const resolved = await resolveApiKey(source, target.mode, optionsFor(target), lookup)
        if (resolved === undefined) return undefined
        // A signed source needs both halves; one half cannot produce a signature,
        // so report "not configured" instead of signing with an empty secret.
        const needsSecret = (source.secretRefs?.(target.mode)?.length ?? 0) > 0
        const secret = needsSecret ? await resolveSecret(source, target.mode, lookup, target.secretKeyRef) : undefined
        if (needsSecret && secret === undefined) return undefined
        const withSecret = secret === undefined ? resolved : { ...resolved, secret }
        if (target.baseUrl === undefined || source.fixedBaseUrl === true) return withSecret
        return {
          ...withSecret,
          baseUrl: target.baseUrl,
          ...(target.baseUrlPinned === true ? { baseUrlPinned: true } : {}),
        }
      },
    },
    read: (target, credential, source, signal) => target.sourceId === 'deepseek' && target.mode === 'account'
      ? readAccountBalance(account(), credential, () => store.clear(target.key))
      : httpReader(target, credential, source, signal),
  })

  reconfigure = () => store.reconfigure()
  ctx.on('deepseek-account/signed-out', () => {
    for (const target of targets()) {
      if (target.sourceId === 'deepseek' && target.mode === 'account') store.clear(target.key)
    }
  })

  const service = new BalanceLineService({
    store,
    targets,
    catalog: () => catalog,
    endpointHints: () => Object.fromEntries(
      Object.entries(providerFacts().hints).flatMap(([provider, endpoint]) => {
        // Scheme + host + pathname only: drops userinfo, query and fragment while
        // letting Client resolve path-scoped plans (e.g. Volcengine /api/coding) like Host.
        try {
          const url = new URL(endpoint)
          if (url.protocol !== 'https:' && url.protocol !== 'http:') return []
          return [[provider, `${url.origin}${url.pathname}`]]
        } catch {
          return []
        }
      }),
    ),
    keyEnvs: () => providerFacts().keyEnvs,
    describe: async target => {
      if (target.sourceId === 'deepseek' && target.mode === 'account') return describeAccount(account())
      const source = findSource(target.sourceId)
      if (source === undefined) return { candidates: [], configured: false }
      return describeCredentials(source, target.mode, optionsFor(target), lookup)
    },
    now,
  })

  // A finished turn is when provider-side settlement has just happened, so this
  // is the most accurate moment to re-read; the store delays and coalesces.
  ctx.on('session/event', (...args) => {
    if (isTurnEnd(args[1])) store.onTurnEnd()
  })
  ctx.effect(() => store.start(), 'dsh-balance-line: refresh scheduling')

  return provideBalanceLine(ctx, service)
}

/**
 * Cordis entry point. The second argument is the loader's resolved config for this
 * entry — a live reference, because the exported schema is a volatile root.
 */
export function apply(ctx: PluginContextLike, config?: VolatileLike<unknown>): void {
  createBalanceLine(ctx, { config })
}
