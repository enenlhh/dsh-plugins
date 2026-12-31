/**
 * The browser half of the Typert RPC contract.
 *
 * The Host face lives in `src/host/typert.ts`; this mirror exists because the
 * browser bundle must not carry zod, and it is the object `remote.$mount()` hands
 * to the platform's Typert registry.
 *
 * Every `strict` parameter codec needs a `create()` factory returning the validator
 * used to decode the wire value. Result codecs declare `mode: 'strict'` with the
 * exact same `typeSymbol` as `src/host/typert.ts` so Host and Client agree on the
 * result contract. The browser bundle does not carry zod, so `decode` is the
 * identity over the already-validated pure JSON value (never wrapped in another
 * envelope). See `tests/client/contribution.test.ts` and `tests/host/typert.test.ts`,
 * which keep both faces and both real registries checked.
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
    /** Only ever `true` here: the one parameter is optional but always passed. */
    acceptsUndefined?: true
    codec: StrictCodecLike
  }>
  result: StrictResultCodecLike
}

export interface ContributionLike {
  package: string
  descriptors: ReadonlyArray<DescriptorLike>
}

/** Absent or boolean — the one parameter this plugin's RPC takes. */
const forceSchema = {
  parse: (value: unknown): unknown => (value === undefined ? undefined : value === true),
}

/**
 * A strict codec built without zod: `schema` is what the wire decodes through, and
 * `create()` is the factory the platform's registry calls to obtain it.
 */
const booleanOrUndefined: StrictCodecLike = {
  mode: 'strict',
  typeSymbol: 'dsh-balance-line#Force',
  create: () => forceSchema,
}

const identitySchema = { parse: (value: unknown): unknown => value }

/** Mirrors the Host result codec's `mode` and `typeSymbol`; wire value stays pure JSON. */
function strictResult(name: string): StrictResultCodecLike {
  return {
    mode: 'strict',
    typeSymbol: `dsh-balance-line#${name}`,
    create: () => identitySchema,
    decode: (value: unknown) => value,
  }
}

/** Must mirror `src/host/typert.ts`: the wire endpoint is `<namespace>/<method>`. */
export const CONTRIBUTION: ContributionLike = {
  package: 'dsh-balance-line',
  descriptors: [
    {
      id: 'dsh-balance-line#balanceLine/getState',
      service: 'balanceLine',
      namespace: 'balanceLine',
      method: 'getState',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'force', wire: 'force', source: 'json', acceptsUndefined: true, codec: booleanOrUndefined }],
      result: strictResult('BalanceLineView'),
    },
    {
      id: 'dsh-balance-line#balanceLine/describeCredentials',
      service: 'balanceLine',
      namespace: 'balanceLine',
      method: 'describeCredentials',
      invocation: { kind: 'direct' },
      parameters: [],
      result: strictResult('CredentialReport'),
    },
  ],
}
