import { normalizeConfig } from '../../src/shared/config.ts'
import { resolveProvider } from '../../src/shared/providers.ts'
import { toSourceCatalog } from '../../src/host/catalog.ts'
import type { SourceCatalog } from '../../src/shared/display.ts'
import type { UsageMode, UsageSnapshot } from '../../src/shared/types.ts'

/** Compute the exact instance key Client and Host agree on for a given config. */
export function resolvedKey(
  provider: string,
  providers: Record<string, unknown>,
  catalog: SourceCatalog = toSourceCatalog(),
  endpointHint?: string,
): string {
  const resolution = resolveProvider({
    provider,
    config: normalizeConfig({ providers }),
    catalog,
    ...(endpointHint === undefined ? {} : { endpointHint }),
  })
  if (resolution.key === undefined) throw new Error(`Expected a target key for ${provider}`)
  return resolution.key
}

/** Find a reading in a single-instance assertion by its source/mode rather than a literal key string. */
export function snapshotBySource(
  snapshots: Record<string, UsageSnapshot>,
  sourceId: string,
  mode?: UsageMode,
): UsageSnapshot | undefined {
  return Object.values(snapshots).find(snapshot => snapshot.sourceId === sourceId && (mode === undefined || snapshot.mode === mode))
}
