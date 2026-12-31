/**
 * Present one `configForms` entry as the settings scope the components consume.
 *
 * The host hands the stored section through undecoded (the patch row declares
 * no schema fields on purpose), so `normalizeConfig` runs here, keeping the
 * single lenient decoder. A namespace the platform has not answered yet keeps
 * `value` undefined, which makes every control render from defaults without
 * writing anything. The decoded snapshot is cached against the platform
 * snapshot it came from so `useSyncExternalStore` sees a stable reference.
 */
import { normalizeConfig, type NotifierConfig } from '../shared/config.ts'
import type { ConfigFormLike, SettingsPathOp } from './types.ts'

/** The profile row id this bundle inserts; also the settings namespace. */
export const SETTINGS_NS = 'lite-notify'

export interface NotifierSettingsSnapshot {
  status: 'loading' | 'ready' | 'unavailable'
  value: NotifierConfig | undefined
  revision: number | undefined
  writable: boolean
}

export interface NotifierSettingsScope {
  getSnapshot(): NotifierSettingsSnapshot
  subscribe(listener: () => void): () => void
  mutate(ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<boolean>
}

/** Controls stay disabled until the host serves the namespace with a revision. */
export function settingsEditable(snapshot: NotifierSettingsSnapshot): boolean {
  return snapshot.status === 'ready' && snapshot.revision !== undefined && snapshot.writable
}

export function notifierSettings(form: ConfigFormLike<unknown>): NotifierSettingsScope {
  let source: unknown
  let decoded: NotifierSettingsSnapshot | undefined

  const snapshot = (): NotifierSettingsSnapshot => {
    const next = form.getSnapshot()
    if (decoded === undefined || next !== source) {
      source = next
      decoded = {
        status: next.status,
        value: next.value === undefined ? undefined : normalizeConfig(next.value),
        revision: next.revision,
        writable: next.writable,
      }
    }
    return decoded
  }

  return {
    getSnapshot: snapshot,
    subscribe: listener => form.subscribe(listener),
    mutate: (ops, expectedRevision) => form.mutate(ops, expectedRevision),
  }
}
