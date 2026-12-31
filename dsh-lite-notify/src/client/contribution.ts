/**
 * The browser half of the plugin's Typert RPC contract.
 *
 * Mirrors `src/host/typert.ts` because the browser bundle must not carry zod:
 * parameter codecs validate through a plain schema factory, and result codecs
 * declare the exact same `mode: 'strict'` / `typeSymbol` as the Host while
 * `decode` is the identity over the already-validated pure JSON value.
 */

export interface StrictCodecLike {
  mode: 'strict'
  typeSymbol: string
  create(): { parse(value: unknown): unknown }
}

export interface StrictResultCodecLike {
  mode: 'strict'
  typeSymbol: string
  create(): { parse(value: unknown): unknown }
  decode(value: unknown): unknown
}

export interface DescriptorLike {
  id: string
  service: string
  namespace: string
  method: string
  invocation: { kind: 'direct' }
  parameters: ReadonlyArray<{
    name: string
    wire: string
    source: 'json'
    codec: StrictCodecLike
  }>
  result: StrictResultCodecLike
}

export interface ContributionLike {
  package: string
  descriptors: ReadonlyArray<DescriptorLike>
}

const sessionIdSchema = {
  parse: (value: unknown): unknown => (typeof value === 'string' ? value : ''),
}

const stringSessionId: StrictCodecLike = {
  mode: 'strict',
  typeSymbol: 'dsh-lite-notify#SessionId',
  create: () => sessionIdSchema,
}

const numberSchema = { parse: (value: unknown): unknown => (typeof value === 'number' && Number.isFinite(value) ? value : 0) }

function numberCodec(name: string): StrictCodecLike {
  return { mode: 'strict', typeSymbol: `dsh-lite-notify#${name}`, create: () => numberSchema }
}

const identitySchema = { parse: (value: unknown): unknown => value }

const languageSchema = { parse: (value: unknown): unknown => (typeof value === 'string' ? value : 'zh') }

const stringLanguage: StrictCodecLike = {
  mode: 'strict',
  typeSymbol: 'dsh-lite-notify#Language',
  create: () => languageSchema,
}

/** Mirrors the Host result codec's `mode` and `typeSymbol`; wire value stays pure JSON. */
function strictResult(name: string): StrictResultCodecLike {
  return {
    mode: 'strict',
    typeSymbol: `dsh-lite-notify#${name}`,
    create: () => identitySchema,
    decode: (value: unknown) => value,
  }
}

/** Must mirror `src/host/typert.ts`: the wire endpoint is `<namespace>/<method>`. */
export const CONTRIBUTION: ContributionLike = {
  package: 'dsh-lite-notify',
  descriptors: [
    {
      id: 'dsh-lite-notify#notifierState/getSummary',
      service: 'notifierState',
      namespace: 'notifierState',
      method: 'getSummary',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'sessionId', wire: 'sessionId', source: 'json', codec: stringSessionId },
        { name: 'minGeneration', wire: 'minGeneration', source: 'json', codec: numberCodec('MinGeneration') },
        { name: 'maxWaitMs', wire: 'maxWaitMs', source: 'json', codec: numberCodec('MaxWaitMs') },
      ],
      result: strictResult('SummaryEntry'),
    },
    {
      id: 'dsh-lite-notify#notifierState/setLocale',
      service: 'notifierState',
      namespace: 'notifierState',
      method: 'setLocale',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'language', wire: 'language', source: 'json', codec: stringLanguage }],
      result: strictResult('Language'),
    },
  ],
}
