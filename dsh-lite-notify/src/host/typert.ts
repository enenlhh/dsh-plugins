import { z } from 'zod'

/**
 * The host half of the plugin's Typert RPC contract: one endpoint,
 * `notifierState/getSummary`, the client fetches an AI summary from.
 *
 * Three requirements here are load-bearing (mirrors `dsh-balance-line`):
 *  - the module must export a NAMED `TYPERT`, and `package.json` must expose it
 *    as `exports["./typert"]` — that is where the loader looks;
 *  - `package` must equal the npm package name exactly;
 *  - every parameter and result codec must be "strict" with a zod **v4**
 *    schema, which is why zod is a runtime dependency rather than a dev one.
 */

export const TYPERT_PACKAGE = 'dsh-lite-notify'
export const TYPERT_SERVICE = 'notifierState'
export const TYPERT_NAMESPACE = 'notifierState'

export interface StrictCodec {
  mode: 'strict'
  typeSymbol: string
  schema: { parse(value: unknown): unknown }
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

const summaryEntrySchema = z.object({
  sessionId: z.string(),
  text: z.string(),
  at: z.number(),
  generation: z.number(),
})

export const TYPERT = {
  package: TYPERT_PACKAGE,
  face: 'host',
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: [
    {
      id: `${TYPERT_PACKAGE}#${TYPERT_NAMESPACE}/setLocale`,
      service: TYPERT_SERVICE,
      namespace: TYPERT_NAMESPACE,
      method: 'setLocale',
      invocation: { kind: 'direct' as const },
      parameters: [
        {
          name: 'language',
          wire: 'language',
          source: 'json' as const,
          codec: strictCodec('Language', z.string()),
        },
      ],
      result: strictCodec('Language', z.string()),
    },
    {
      id: `${TYPERT_PACKAGE}#${TYPERT_NAMESPACE}/getSummary`,
      service: TYPERT_SERVICE,
      namespace: TYPERT_NAMESPACE,
      method: 'getSummary',
      invocation: { kind: 'direct' as const },
      parameters: [
        {
          name: 'sessionId',
          wire: 'sessionId',
          source: 'json' as const,
          codec: strictCodec('SessionId', z.string()),
        },
        {
          name: 'minGeneration',
          wire: 'minGeneration',
          source: 'json' as const,
          codec: strictCodec('MinGeneration', z.number()),
        },
        {
          name: 'maxWaitMs',
          wire: 'maxWaitMs',
          source: 'json' as const,
          codec: strictCodec('MaxWaitMs', z.number()),
        },
      ],
      result: strictCodec('SummaryEntry', summaryEntrySchema),
    },
  ],
}

/** The service face the gateway dispatches `getSummary` against. */
export interface NotifierStateService {
  getSummary(sessionId: string, minGeneration: number, maxWaitMs: number): Promise<{
    sessionId: string
    text: string
    at: number
    generation: number
  }>
  setLocale(language: string): Promise<{ language: string }>
}

/**
 * Bind the service into the gateway. `service` must be the object itself,
 * `serviceKey` the registered name, and `namespace` the RPC namespace; any
 * mismatch fails every dispatch as `gateway/binding-invalid`, which looks like
 * "the client silently got nothing".
 */
export function provideNotifierState(ctx: { provide(name: string, value: unknown): void }, service: NotifierStateService): void {
  Object.defineProperty(service, 'typertRemote', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: { service, serviceKey: TYPERT_SERVICE, namespace: TYPERT_NAMESPACE },
  })
  ctx.provide(TYPERT_SERVICE, service)
}
