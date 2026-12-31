import { ALL_SOURCES } from './sources/index.ts'
import type { UsageSource } from './sources/types.ts'
import type { UsageMode } from '../shared/types.ts'
import { OPENAI_BILLING_URL, type SourceCatalog, type SourceCatalogEntry } from '../shared/display.ts'
import { originOf } from '../shared/providers.ts'

/** Flatten the adapters into plain JSON, because this crosses the RPC boundary. */
export function toSourceCatalog(sources: readonly UsageSource[] = ALL_SOURCES): SourceCatalog {
  const catalog: SourceCatalog = sources.map(source => {
    const defaultBaseUrl: Partial<Record<UsageMode, string>> = {}
    const credentialRefs: Partial<Record<UsageMode, string[]>> = {}
    const secretCredentialRefs: Partial<Record<UsageMode, string[]>> = {}
    const officialOrigins: Partial<Record<UsageMode, string[]>> = {}

    for (const mode of source.modes) {
      const base = source.defaultBaseUrl(mode)
      if (base !== undefined) defaultBaseUrl[mode] = base
      const origins = [
        originOf(base),
        ...(source.officialOrigins?.[mode] ?? []).map(originOf),
        ...(source.fallbackRequests?.({ mode, apiKey: '' }) ?? []).map(request => originOf(request.url)),
      ].filter((value): value is string => value !== undefined)
      officialOrigins[mode] = [...new Set(origins)]
      credentialRefs[mode] = [...source.credentialRefs(mode)]
      const secretRefs = source.secretRefs?.(mode)
      if (secretRefs !== undefined && secretRefs.length > 0) secretCredentialRefs[mode] = [...secretRefs]
    }

    const entry: SourceCatalogEntry = {
      id: source.id,
      displayName: source.displayName,
      modes: [...source.modes],
      requiresBaseUrl: source.requiresBaseUrl === true,
      defaultBaseUrl,
      credentialRefs,
      officialOrigins,
    }
    if (source.fixedBaseUrl === true) entry.fixedBaseUrl = true
    if (source.adminEditableBaseUrl === true) entry.adminEditableBaseUrl = true
    if (source.adminOfficialOrigins !== undefined) entry.adminOfficialOrigins = [...source.adminOfficialOrigins]
    if (source.adminOriginMap !== undefined) entry.adminOriginMap = { ...source.adminOriginMap }
    if (source.adminRequiresUserId === true) entry.adminRequiresUserId = true
    if (Object.keys(secretCredentialRefs).length > 0) entry.secretCredentialRefs = secretCredentialRefs
    if (source.id === 'openai') entry.unavailable = { reason: 'openai-public-api', billingUrl: OPENAI_BILLING_URL }
    return entry
  })
  // Keep the normal-key limitation visible even for a caller supplying a subset
  // without the opt-in Admin adapter. Auto must never select privileged mode.
  if (!catalog.some(entry => entry.id === 'openai')) catalog.push({
    id: 'openai', displayName: 'OpenAI', modes: [], requiresBaseUrl: false,
    defaultBaseUrl: {}, credentialRefs: {},
    unavailable: { reason: 'openai-public-api', billingUrl: OPENAI_BILLING_URL },
  })
  return catalog
}
