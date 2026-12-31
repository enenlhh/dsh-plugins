import { z } from "zod";
// src/host/typert.ts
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
const TYPERT_PACKAGE = "dsh-lite-notify";
const TYPERT_SERVICE = "notifierState";
const TYPERT_NAMESPACE = "notifierState";
function strictCodec(name, schema) {
	return {
		mode: "strict",
		typeSymbol: `${TYPERT_PACKAGE}#${name}`,
		schema,
		create: () => schema,
		encode: (value) => schema.parse(value),
		decode: (value) => schema.parse(value)
	};
}
const summaryEntrySchema = z.object({
	sessionId: z.string(),
	text: z.string(),
	at: z.number(),
	generation: z.number()
});
const TYPERT = {
	package: TYPERT_PACKAGE,
	face: "host",
	schemas: [],
	model: {
		services: [],
		events: [],
		objects: []
	},
	invocations: [{
		id: `${TYPERT_PACKAGE}#${TYPERT_NAMESPACE}/setLocale`,
		service: TYPERT_SERVICE,
		namespace: TYPERT_NAMESPACE,
		method: "setLocale",
		invocation: { kind: "direct" },
		parameters: [{
			name: "language",
			wire: "language",
			source: "json",
			codec: strictCodec("Language", z.string())
		}],
		result: strictCodec("Language", z.string())
	}, {
		id: `${TYPERT_PACKAGE}#${TYPERT_NAMESPACE}/getSummary`,
		service: TYPERT_SERVICE,
		namespace: TYPERT_NAMESPACE,
		method: "getSummary",
		invocation: { kind: "direct" },
		parameters: [
			{
				name: "sessionId",
				wire: "sessionId",
				source: "json",
				codec: strictCodec("SessionId", z.string())
			},
			{
				name: "minGeneration",
				wire: "minGeneration",
				source: "json",
				codec: strictCodec("MinGeneration", z.number())
			},
			{
				name: "maxWaitMs",
				wire: "maxWaitMs",
				source: "json",
				codec: strictCodec("MaxWaitMs", z.number())
			}
		],
		result: strictCodec("SummaryEntry", summaryEntrySchema)
	}]
};
/**
* Bind the service into the gateway. `service` must be the object itself,
* `serviceKey` the registered name, and `namespace` the RPC namespace; any
* mismatch fails every dispatch as `gateway/binding-invalid`, which looks like
* "the client silently got nothing".
*/
function provideNotifierState(ctx, service) {
	Object.defineProperty(service, "typertRemote", {
		configurable: false,
		enumerable: false,
		writable: false,
		value: {
			service,
			serviceKey: TYPERT_SERVICE,
			namespace: TYPERT_NAMESPACE
		}
	});
	ctx.provide(TYPERT_SERVICE, service);
}
export { TYPERT, TYPERT_NAMESPACE, TYPERT_PACKAGE, TYPERT_SERVICE, provideNotifierState, strictCodec };
