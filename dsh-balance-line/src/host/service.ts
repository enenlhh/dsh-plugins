import type { CredentialDescription } from './credentials.ts'
import type { UsageTarget } from './targets.ts'
import type { SourceCatalog } from '../shared/display.ts'
import type { UsageSnapshot } from '../shared/types.ts'
import type { CredentialReport, BalanceLineView } from '../shared/rpc.ts'

export type { CredentialReport, BalanceLineView } from '../shared/rpc.ts'

/** Cordis service key the RPC gateway resolves. */
export const BALANCE_LINE_SERVICE = 'balanceLine'
/** RPC namespace; the wire endpoint is `<namespace>/<method>`. */
export const BALANCE_LINE_RPC_NAMESPACE = 'balanceLine'

export interface BalanceLineStoreLike {
  refresh(key: string, options?: { force?: boolean; onlyIfMissing?: boolean }): Promise<UsageSnapshot>
  snapshots(): Record<string, UsageSnapshot>
}

export interface BalanceLineServiceDeps {
  store: BalanceLineStoreLike
  targets(): UsageTarget[]
  catalog(): SourceCatalog
  endpointHints?(): Record<string, string>
  keyEnvs?(): Record<string, string>
  describe(target: UsageTarget): Promise<CredentialDescription>
  now(): number
}

/**
 * The browser-facing face of the plugin. Tiny on purpose: one poll method and one
 * credential-status method. Configuration is *not* here — the settings namespace
 * already carries it to the browser over the platform's own transport.
 */
export class BalanceLineService {
  private readonly deps: BalanceLineServiceDeps

  constructor(deps: BalanceLineServiceDeps) {
    this.deps = deps
  }

  /**
   * Initialize a missing account identity, otherwise report cached readings.
   * The host owns periodic/turn refreshes; polling this method cannot shorten
   * that cadence. Forcing is reserved for an explicit refresh.
   *
   * Settled rather than all: one unreachable provider must not blank the whole
   * status line for the others.
   */
  async getState(force?: boolean): Promise<BalanceLineView> {
    const options = force === true ? { force: true } : { onlyIfMissing: true }
    // Config or credential edits during an outstanding read may introduce new
    // instance keys. Initialize those added keys (bounded rounds), without
    // re-forcing targets that already had their turn.
    const seen = new Set<string>()
    for (let round = 0; round < 4; round += 1) {
      const pending = this.deps.targets().filter(target => !seen.has(target.key))
      if (pending.length === 0) break
      for (const target of pending) seen.add(target.key)
      const roundOptions = round === 0 ? options : { ...options, force: false, onlyIfMissing: true }
      await Promise.allSettled(pending.map(target => this.deps.store.refresh(target.key, roundOptions)))
    }

    const keyEnvs = this.deps.keyEnvs?.()
    return {
      sources: this.deps.catalog(),
      snapshots: this.deps.store.snapshots(),
      ...(this.deps.endpointHints === undefined ? {} : { endpointHints: this.deps.endpointHints() }),
      ...(keyEnvs === undefined || Object.keys(keyEnvs).length === 0 ? {} : { keyEnvs }),
      checkedAt: this.deps.now(),
    }
  }

  /** Credential status per target key, never a secret value. */
  async describeCredentials(): Promise<CredentialReport> {
    const credentials: Record<string, CredentialDescription> = {}
    for (const target of this.deps.targets()) {
      credentials[target.key] = await this.deps.describe(target)
    }
    return { credentials }
  }
}
