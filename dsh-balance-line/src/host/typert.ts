import { z } from 'zod'

/**
 * The host half of the Typert RPC contract.
 *
 * Three requirements here are not obvious and are load-bearing:
 *  - the module must export a NAMED `TYPERT`, and `package.json` must expose it
 *    as `exports["./typert"]` — that is where the loader looks;
 *  - `package` must equal the npm package name exactly;
 *  - every parameter and result codec must be "strict" and carry a zod **v4**
 *    schema (the loader checks `'_zod' in schema`), which is why zod is a runtime
 *    dependency rather than a dev one.
 *
 * Result codecs supply `encode` so the API gateway validates results against
 * their zod schema before putting them on the wire. `encode` returns plain JSON
 * (no byte attachments), so the wire value inside the gateway's `RemoteResult`
 * envelope is the validated object itself. The browser mirror declares the same
 * `mode: 'strict'` and `typeSymbol` and decodes the pure JSON identity.
 *
 * `model` is mandatory even when empty.
 */

export const TYPERT_PACKAGE = 'dsh-balance-line'
export const TYPERT_SERVICE = 'balanceLine'
export const TYPERT_NAMESPACE = 'balanceLine'

export interface StrictCodec {
  mode: 'strict'
  typeSymbol: string
  schema: { parse(value: unknown): unknown; _zod?: unknown }
  create(): unknown
  encode(value: unknown): unknown
  decode(value: unknown): unknown
}

export function strictCodec(name: string, schema: z.ZodType): StrictCodec {
  return {
    mode: 'strict',
    typeSymbol: `${TYPERT_PACKAGE}#${name}`,
    schema,
    create: () => schema,
    encode: (value: unknown) => schema.parse(value),
    decode: (value: unknown) => schema.parse(value),
  }
}

const usageModeSchema = z.enum(['api', 'account', 'coding-plan', 'admin'])

const balanceSchema = z.object({
  amount: z.number(),
  currency: z.string(),
  granted: z.number().optional(),
  toppedUp: z.number().optional(),
})

const quotaWindowSchema = z.object({
  id: z.string(),
  usedPercent: z.number(),
  used: z.number().optional(),
  limit: z.number().optional(),
  resetsAt: z.number().optional(),
})

const snapshotErrorSchema = z.object({
  kind: z.enum(['config', 'auth', 'http', 'network', 'parse', 'unknown']),
  detail: z.string().optional(),
})

const snapshotSchema = z.object({
  sourceId: z.string(),
  mode: usageModeSchema,
  balances: z.array(balanceSchema),
  windows: z.array(quotaWindowSchema),
  tokenUsage: z.object({
    amount: z.number(),
    currency: z.string(),
  }).optional(),
  currentMonthSpend: z.object({
    amount: z.number().nullable(),
    currency: z.literal('USD'),
    scope: z.literal('organization'),
    monthStart: z.number(),
    monthEnd: z.number(),
  }).optional(),
  fetchedAt: z.number(),
  stale: z.boolean().optional(),
  error: snapshotErrorSchema.optional(),
})

const catalogEntrySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  modes: z.array(usageModeSchema),
  requiresBaseUrl: z.boolean(),
  defaultBaseUrl: z.record(z.string(), z.string()),
  credentialRefs: z.record(z.string(), z.array(z.string())),
  officialOrigins: z.record(z.string(), z.array(z.string())).optional(),
  adminEditableBaseUrl: z.boolean().optional(),
  adminOfficialOrigins: z.array(z.string()).optional(),
  adminOriginMap: z.record(z.string(), z.string()).optional(),
  adminRequiresUserId: z.boolean().optional(),
  secretCredentialRefs: z.record(z.string(), z.array(z.string())).optional(),
  fixedBaseUrl: z.boolean().optional(),
  unavailable: z.object({
    reason: z.literal('openai-public-api'),
    billingUrl: z.literal('https://platform.openai.com/settings/organization/billing/overview'),
  }).optional(),
})

const credentialCandidateSchema = z.object({
  ref: z.string(),
  configured: z.boolean(),
  source: z.string().optional(),
  writable: z.boolean().optional(),
})

const credentialDescriptionSchema = z.object({
  candidates: z.array(credentialCandidateSchema),
  configured: z.boolean(),
  ref: z.string().optional(),
  source: z.string().optional(),
  writable: z.boolean().optional(),
  secretCandidates: z.array(credentialCandidateSchema).optional(),
  secretRef: z.string().optional(),
  secretMissing: z.boolean().optional(),
})

export const balanceLineViewSchema = z.object({
  sources: z.array(catalogEntrySchema),
  snapshots: z.record(z.string(), snapshotSchema),
  endpointHints: z.record(z.string(), z.string()).optional(),
  keyEnvs: z.record(z.string(), z.string()).optional(),
  checkedAt: z.number(),
})

export const credentialReportSchema = z.object({
  credentials: z.record(z.string(), credentialDescriptionSchema),
})

export const TYPERT = {
  package: TYPERT_PACKAGE,
  face: 'host',
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: [
    {
      id: `${TYPERT_PACKAGE}#${TYPERT_NAMESPACE}/getState`,
      service: TYPERT_SERVICE,
      namespace: TYPERT_NAMESPACE,
      method: 'getState',
      invocation: { kind: 'direct' as const },
      // The client must always pass `force` (arity is exact) but may pass
      // undefined, which is what `acceptsUndefined` is for.
      parameters: [
        {
          name: 'force',
          wire: 'force',
          source: 'json' as const,
          acceptsUndefined: true,
          codec: strictCodec('Force', z.boolean().optional()),
        },
      ],
      result: strictCodec('BalanceLineView', balanceLineViewSchema),
    },
    {
      id: `${TYPERT_PACKAGE}#${TYPERT_NAMESPACE}/describeCredentials`,
      service: TYPERT_SERVICE,
      namespace: TYPERT_NAMESPACE,
      method: 'describeCredentials',
      invocation: { kind: 'direct' as const },
      parameters: [],
      result: strictCodec('CredentialReport', credentialReportSchema),
    },
  ],
}
