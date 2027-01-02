/**
 * Structural mirrors of the platform services this plugin's browser half uses.
 *
 * The client bundle runs inside the shell's module table, so it must not import
 * platform packages at runtime — and typing them structurally also avoids
 * interface-merge collisions with Harness Client package typings. The shapes
 * mirror the DSH 0.4 `uiSession:sessionStatus` table, the Session Controller
 * list, `configForms`, locale, and slots. These declarations alone do not prove
 * compatibility with every version in engines.dsh; the runtime checks do that.
 */

export interface Translate {
  (key: string, params?: Record<string, unknown>): string
}

/** The observable contract every platform snapshot source shares. */
export interface HostObservable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** Common identity carried by every Session-scoped pending interaction. */
export interface PendingInteractionLike {
  readonly key: string
  readonly kind: string
  readonly sessionId: string
}

/** One row of the `uiSession:sessionStatus` table. */
export interface SessionStatusLike {
  readonly running: boolean | undefined
  readonly pendingInteraction: PendingInteractionLike | undefined
  readonly completionUnread: boolean
  readonly completionFailed: boolean
}

/** Status facts indexed by Session identity. */
export type SessionStatusSnapshotLike = ReadonlyMap<string, SessionStatusLike>

/** Some DSH builds expose the reading record behind the status table. */
export interface SessionStatusTableLike extends HostObservable<SessionStatusSnapshotLike> {
  readonly reading?: {
    readonly state?: HostObservable<{
      readonly items: Readonly<Record<string, { readonly completedTurn: number }>>
    }>
  }
}

/** The list row slice the notifier reads for notification text. */
export interface SessionSummaryLike {
  readonly id: string
  /** Human-facing label: durable title, project basename, then session id. */
  readonly displayTitle: string
  readonly cwd?: string
}

export interface SessionListStateLike {
  readonly byId: Readonly<Record<string, SessionSummaryLike & SessionLineageLike>>
  /**
   * Full attached-session projection values; `turnOutline` carries the ≤120
   * character last-reply preview. Absent for sessions this connection never
   * covered (the summary list rows exclude it by contract).
   */
  readonly projectionsBySession?: Readonly<Record<string, {
    readonly values?: SessionProjectionValuesLike
  }>>
}

/** Durable pending input reconstructed from the agent inbox projection. */
export interface SessionInboxValuesLike {
  readonly 'next-turn'?: ReadonlyArray<unknown>
  readonly 'next-step'?: ReadonlyArray<unknown>
}

/** Durable goal value; live continuation activation is deliberately absent. */
export interface SessionGoalValuesLike {
  readonly goal?: {
    readonly id: string
    readonly revision: number
    readonly phase: string
  }
}

/** Projection values the notifier reads from a session summary or an attached session. */
export interface SessionProjectionValuesLike {
  readonly turnOutline?: ReadonlyArray<{ readonly turn: number; readonly response: string }>
  readonly inbox?: SessionInboxValuesLike
  readonly goal?: SessionGoalValuesLike | null
}

/** Session summary row fields used to exclude subagent children and walk the delegation tree. */
export interface SessionLineageLike {
  readonly origin?: string
  readonly parentId?: string
  readonly running?: boolean
  readonly projectionValues?: SessionProjectionValuesLike
}

/** The `sessions` Controller service face the notifier reads. */
export interface SessionsLike {
  readonly list: HostObservable<SessionListStateLike>
}

/** The `uiSession` face the notifier reads. */
export interface UiSessionLike {
  readonly sessionStatus: SessionStatusTableLike
}

/** The `uiWorkspace` face the notifier uses to open a session on notification click. */
export interface UiWorkspaceLike {
  openSession(target: string): void
}

/** One namespace's settings projection, with the platform's own status names. */
export interface ConfigFormSnapshotLike<T> {
  status: 'loading' | 'ready' | 'unavailable'
  value: T | undefined
  revision: number | undefined
  writable: boolean
}

/** The read/write surface `configForms.get()` returns for one namespace. */
export interface ConfigFormLike<T> {
  getSnapshot(): ConfigFormSnapshotLike<T>
  subscribe(listener: () => void): () => void
  mutate(ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<boolean>
}

/** Structural mirror of the model catalog the platform serves on `remote:models`. */
export interface ModelCatalogLike {
  groups: ReadonlyArray<{ id: string; name: string; models: ReadonlyArray<{ id: string; name: string }> }>
}

/** One provider/model pair, addressable by the host's LLM service. */
export interface ModelRoute {
  provider: string
  model: string
}

export interface SettingsPathOp {
  op: 'set' | 'unset'
  path: string[]
  value?: unknown
}

export interface SlotRegistryLike {
  inject(key: string, callback: () => unknown): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}

export interface LocaleRuntimeLike {
  register(namespace: string, dictionaries: Record<string, Record<string, string>>): () => void
  bind(namespace: string): Translate
  getSnapshot(): { active: string; revision?: number }
  subscribe(listener: () => void): () => void
}

/** Structural mirror of the Client root context this plugin's apply() receives. */
export interface ClientContextLike {
  inject(names: readonly string[], callback: (ctx: ClientContextLike) => void): void
  effect(callback: () => (() => void) | void, label?: string): void
  on(event: string, handler: (...args: unknown[]) => void): () => void
  get(name: string): unknown
  locale: LocaleRuntimeLike
  slots: SlotRegistryLike
  configForms: { get(namespace: string): ConfigFormLike<unknown> }
  /** The client RPC transport; `$mount` installs this plugin's own contribution. */
  remote: {
    $mount(contribution: unknown): Promise<() => void>
    /** Subscribe to a Host-emitted Remote event when the transport exposes it. */
    $on?(event: string, handler: (...args: unknown[]) => void): () => void
  }
  uiSession: UiSessionLike
  sessions: SessionsLike
  /** Present in the standard web client; declared only in the settings-phase inject. */
  uiWorkspace?: UiWorkspaceLike
}
