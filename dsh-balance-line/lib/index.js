import { createHash, createHmac } from "node:crypto";
import { createRequire } from "node:module";
import z from "@deepseek-ai/schemastery";
// src/host/sources/normalize.ts
/** Shared normalization helpers for provider payloads. */
/** Numbers and numeric strings to a finite number; anything else is absent. */
function toFiniteNumber(value) {
	if (typeof value === "number") return Number.isFinite(value) ? value : void 0;
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed === "") return void 0;
		const parsed = Number(trimmed);
		return Number.isFinite(parsed) ? parsed : void 0;
	}
}
/** Clamp to 0..100 and round to one decimal. */
function clampPercent(value) {
	if (!Number.isFinite(value)) return 0;
	return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}
/**
* Percentages arrive in two conventions: 0..1 fractions and 0..100 percentages.
* Values `<= 1` are read as fractions (so a literal "1" means 100%), anything
* larger is read as a percentage. Invalid or negative input yields `null`.
*/
function normalizePercent(value) {
	const parsed = toFiniteNumber(value);
	if (parsed === void 0 || parsed < 0) return null;
	return clampPercent(parsed <= 1 ? parsed * 100 : parsed);
}
function fromNumericInstant(value) {
	if (!Number.isFinite(value) || value <= 0) return void 0;
	return value > 1e12 ? Math.round(value) : Math.round(value * 1e3);
}
/**
* Reset instants arrive as unix seconds, unix milliseconds, numeric strings or
* ISO timestamps; all of them become epoch milliseconds. Missing or nonsense
* values become `undefined` rather than a bogus date.
*/
function normalizeResetAt(value) {
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed === "") return void 0;
		if (/^\d+(\.\d+)?$/.test(trimmed)) {
			const numeric = toFiniteNumber(trimmed);
			return numeric === void 0 ? void 0 : fromNumericInstant(numeric);
		}
		const parsed = Date.parse(trimmed);
		return Number.isFinite(parsed) ? parsed : void 0;
	}
	const numeric = toFiniteNumber(value);
	return numeric === void 0 ? void 0 : fromNumericInstant(numeric);
}
/** Trim whitespace, trailing slashes and a trailing `/vN` API version segment. */
function normalizeBaseUrl(value) {
	if (typeof value !== "string") return void 0;
	const trimmed = value.trim().replace(/\/+$/, "");
	if (trimmed === "") return void 0;
	const withoutVersion = trimmed.replace(/\/v\d+$/i, "");
	return withoutVersion === "" ? void 0 : withoutVersion;
}
// src/host/sources/types.ts
var SourceError = class extends Error {
	kind;
	constructor(kind, message) {
		super(message);
		this.name = "SourceError";
		this.kind = kind;
	}
};
// src/host/sources/deepseek.ts
const DEFAULT_BASE_URL$2 = "https://api.deepseek.com";
const BALANCE_PATH$2 = "/user/balance";
/**
* DeepSeek returns one entry per currency and the order is not stable, so a
* fixed "first entry" read makes the displayed balance flip between the real
* value and zero. Rule: prefer an entry with a positive balance, prefer CNY
* among equals (the open platform's primary currency), and fall back to CNY or
* the first entry so the result never depends on response ordering.
*/
function pickBalanceInfo(infos) {
	if (!Array.isArray(infos)) return void 0;
	const entries = [];
	for (const raw of infos) {
		if (raw === null || typeof raw !== "object") continue;
		const entry = raw;
		const amount = toFiniteNumber(entry.total_balance);
		if (amount === void 0) continue;
		const granted = toFiniteNumber(entry.granted_balance);
		const toppedUp = toFiniteNumber(entry.topped_up_balance);
		entries.push({
			amount,
			currency: typeof entry.currency === "string" ? entry.currency : "",
			...granted === void 0 ? {} : { granted },
			...toppedUp === void 0 ? {} : { toppedUp }
		});
	}
	if (entries.length === 0) return void 0;
	const cnyOf = (list) => list.find((entry) => entry.currency.toUpperCase() === "CNY");
	const funded = entries.filter((entry) => entry.amount > 0);
	return cnyOf(funded) ?? funded[0] ?? cnyOf(entries) ?? entries[0];
}
/** DeepSeek balances: API keys and Harness account grants are separate identities. */
const deepseek = {
	id: "deepseek",
	displayName: "DeepSeek",
	modes: ["api", "account"],
	credentialRefs: (mode) => mode === "account" ? [] : ["DEEPSEEK_API_KEY"],
	defaultBaseUrl: (mode) => mode === "account" ? "https://platform.deepseek.com" : DEFAULT_BASE_URL$2,
	request(input) {
		if (input.mode === "account") throw new SourceError("config", "Account balance requires the Harness account service");
		return {
			url: `${normalizeBaseUrl(input.baseUrl) ?? DEFAULT_BASE_URL$2}${BALANCE_PATH$2}`,
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				accept: "application/json"
			}
		};
	},
	parse(payload, mode) {
		if (mode === "account") return parseAccountBalance(payload);
		const root = payload !== null && typeof payload === "object" ? payload : void 0;
		const picked = root === void 0 ? void 0 : pickBalanceInfo(root.balance_infos);
		if (picked === void 0) throw new SourceError("parse", "DeepSeek balance response contains no usable balance_infos");
		return {
			balances: [{
				amount: picked.amount,
				currency: picked.currency,
				...picked.granted === void 0 ? {} : { granted: picked.granted },
				...picked.toppedUp === void 0 ? {} : { toppedUp: picked.toppedUp }
			}],
			windows: []
		};
	}
};
/** Parse the account service's sanitized normal and bonus wallets (major units). */
function parseAccountBalance(payload) {
	const root = payload !== null && typeof payload === "object" ? payload : void 0;
	if (root?.status === "failed") throw new SourceError("http", "Harness account balance is temporarily unavailable");
	if (root?.status !== "ready" || !Array.isArray(root.value) || !Array.isArray(root.bonusWallets)) throw new SourceError("parse", "Invalid Harness account balance response");
	const wallets = /* @__PURE__ */ new Map();
	for (const [rows, field] of [[root.value, "toppedUp"], [root.bonusWallets, "granted"]]) for (const raw of rows) {
		const row = raw !== null && typeof raw === "object" ? raw : void 0;
		const amount = toFiniteNumber(row?.balance);
		const currency = row?.currency;
		if (amount === void 0 || currency !== "CNY" && currency !== "USD") throw new SourceError("parse", "Invalid Harness account wallet");
		const wallet = wallets.get(currency) ?? {
			toppedUp: 0,
			granted: 0
		};
		wallet[field] += amount;
		if (!Number.isFinite(wallet[field])) throw new SourceError("parse", "Invalid Harness account wallet total");
		wallets.set(currency, wallet);
	}
	const picked = pickBalanceInfo([...wallets].map(([currency, wallet]) => ({
		currency,
		total_balance: wallet.toppedUp + wallet.granted,
		granted_balance: wallet.granted,
		topped_up_balance: wallet.toppedUp
	})));
	if (picked === void 0) throw new SourceError("parse", "Harness account has no usable wallets");
	return {
		balances: [picked],
		windows: []
	};
}
// src/host/deepseek-account.ts
function clientMetadata() {
	let version = "";
	try {
		version = createRequire(import.meta.url)("@deepseek-ai/dsh-llm/package.json").version;
	} catch {}
	return {
		version,
		locale: Intl.DateTimeFormat().resolvedOptions().locale,
		timezoneOffsetSeconds: -(/* @__PURE__ */ new Date()).getTimezoneOffset() * 60
	};
}
/** Do not export the grant or its digest across the plugin RPC boundary. */
async function resolveAccountCredential(account) {
	if (typeof account?.getPlatformSession !== "function" || typeof account.getBalance !== "function") return void 0;
	try {
		const session = await account.getPlatformSession();
		if (session === null || typeof session.token !== "string" || session.token.trim() === "") return void 0;
		return {
			apiKey: "",
			ref: "deepseek-account",
			origin: "account",
			identity: createHash("sha256").update(JSON.stringify([session.origin, session.token])).digest("hex")
		};
	} catch {
		return;
	}
}
async function describeAccount(account) {
	return {
		candidates: [],
		configured: await resolveAccountCredential(account) !== void 0,
		source: "account",
		writable: false
	};
}
/** The host service owns authorization, destination validation, timeouts and grant expiry. */
async function readAccountBalance(account, credential, invalidate) {
	const matches = async () => (await resolveAccountCredential(account))?.identity === credential.identity;
	if (account === void 0 || !await matches()) {
		invalidate();
		throw new SourceError("config", "DeepSeek account changed; sign in through Harness account settings");
	}
	let payload;
	try {
		payload = await account.getBalance(clientMetadata());
	} catch {
		if (!await matches()) invalidate();
		throw new SourceError("http", "Harness account balance is temporarily unavailable");
	}
	if (!await matches()) {
		invalidate();
		throw new SourceError("config", "DeepSeek account changed; sign in through Harness account settings");
	}
	if (payload === null) throw new SourceError("auth", "DeepSeek account balance requires a valid Harness login");
	return parseAccountBalance(payload);
}
// src/shared/config.ts
const DEFAULT_CONFIG = {
	order: [],
	providers: {},
	refresh: {
		intervalMinutes: 5,
		turnEndDelayMs: 2e3,
		minIntervalSeconds: 60
	},
	display: {
		thresholdWarnPercent: 80,
		thresholdCriticalPercent: 95,
		progressBar: true
	}
};
const PROVIDER_MODES = [
	"api",
	"account",
	"coding-plan",
	"admin",
	"hidden",
	"auto"
];
function asRecord$12(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function cleanString(value) {
	return typeof value === "string" ? value.trim() : "";
}
function clampInt(value, minimum, maximum, fallback) {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(maximum, Math.max(minimum, Math.round(value)));
}
/** Own-key dictionary write that never touches the object's prototype. */
function isSafeKey(key) {
	return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}
function setOwn(target, key, value) {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true
	});
}
function normalizeRefresh(value) {
	const root = asRecord$12(value) ?? {};
	const defaults = DEFAULT_CONFIG.refresh;
	return {
		intervalMinutes: clampInt(root.intervalMinutes, 1, 1440, defaults.intervalMinutes),
		turnEndDelayMs: clampInt(root.turnEndDelayMs, 0, 6e4, defaults.turnEndDelayMs),
		minIntervalSeconds: clampInt(root.minIntervalSeconds, 0, 3600, defaults.minIntervalSeconds)
	};
}
function normalizeDisplay(value) {
	const root = asRecord$12(value) ?? {};
	const defaults = DEFAULT_CONFIG.display;
	const progressBar = typeof root.progressBar === "boolean" ? root.progressBar : defaults.progressBar;
	const thresholdWarnPercent = clampInt(root.thresholdWarnPercent, 1, 100, defaults.thresholdWarnPercent);
	const thresholdCriticalPercent = clampInt(root.thresholdCriticalPercent, 1, 100, defaults.thresholdCriticalPercent);
	if (thresholdWarnPercent >= thresholdCriticalPercent) return {
		...defaults,
		progressBar
	};
	return {
		thresholdWarnPercent,
		thresholdCriticalPercent,
		progressBar
	};
}
function normalizeProviders(value) {
	const root = asRecord$12(value);
	if (root === void 0) return {};
	const providers = {};
	for (const [id, raw] of Object.entries(root)) {
		if (!isSafeKey(id)) continue;
		const entry = asRecord$12(raw);
		if (entry === void 0) continue;
		const rawMode = cleanString(entry.mode);
		const normalized = { mode: PROVIDER_MODES.includes(rawMode) ? rawMode : "auto" };
		const sourceId = cleanString(entry.sourceId);
		if (sourceId !== "") normalized.sourceId = sourceId;
		const baseUrl = cleanString(entry.baseUrl);
		if (baseUrl !== "") normalized.baseUrl = baseUrl;
		const apiKeyRef = cleanString(entry.apiKeyRef);
		if (apiKeyRef !== "") normalized.apiKeyRef = apiKeyRef;
		const secretKeyRef = cleanString(entry.secretKeyRef);
		if (secretKeyRef !== "") normalized.secretKeyRef = secretKeyRef;
		const adminKeyRef = cleanString(entry.adminKeyRef);
		if (adminKeyRef !== "") normalized.adminKeyRef = adminKeyRef;
		const userId = typeof entry.userId === "number" && Number.isSafeInteger(entry.userId) && entry.userId >= 0 ? String(entry.userId) : cleanString(entry.userId);
		if (userId !== "") normalized.userId = userId;
		setOwn(providers, id, normalized);
	}
	return providers;
}
/** Keep the stored order sane and append providers it does not mention. */
function normalizeOrder(value, providers) {
	const order = [];
	if (Array.isArray(value)) for (const raw of value) {
		const id = cleanString(raw);
		if (id === "" || !isSafeKey(id) || order.includes(id)) continue;
		order.push(id);
	}
	for (const id of Object.keys(providers)) {
		if (!isSafeKey(id)) continue;
		if (!order.includes(id)) order.push(id);
	}
	return order;
}
/**
* Turn whatever the hand-editable settings document contains into a usable
* config. Deliberately never throws: the settings provider calls the schema
* synchronously at registration time, and a dirty section must not block the
* plugin from loading. Malformed pieces fall back to defaults instead.
*/
function normalizeConfig(raw) {
	const root = asRecord$12(raw) ?? {};
	const providers = normalizeProviders(root.providers);
	return {
		order: normalizeOrder(root.order, providers),
		providers,
		refresh: normalizeRefresh(root.refresh),
		display: normalizeDisplay(root.display)
	};
}
const PROVIDER_HINTS = [
	{
		sourceId: "sub2api",
		pattern: /sub-?2-?api/
	},
	{
		sourceId: "newapi",
		pattern: /new[-_]?api/
	},
	{
		sourceId: "openrouter",
		pattern: /openrouter/
	},
	{
		sourceId: "zai",
		pattern: /(zai|zhipu|bigmodel|glm)/
	},
	{
		sourceId: "kimi",
		pattern: /(kimi|moonshot)/
	},
	{
		sourceId: "opencode",
		pattern: /opencode/
	},
	{
		sourceId: "deepseek",
		pattern: /deepseek/
	}
];
/** Volcengine auto-detection accepts only these exact route ids (case-insensitive). */
const VOLCENGINE_PROVIDER_IDS = /* @__PURE__ */ new Set(["volces", "volcengine"]);
/**
* MiMo queries fixed official hosts (`fixedBaseUrl`), so like Volcengine it must
* never bind to a route merely containing `mimo` (e.g. a third-party `mimo-relay`).
*/
const MIMO_PROVIDER_IDS = /* @__PURE__ */ new Set([
	"mimo",
	"xiaomi-mimo",
	"xiaomimimo",
	"mimo-token-plan",
	"xiaomi-mimo-token-plan"
]);
/**
* New vendor sources use exact route-id sets (like Volcengine) rather than loose
* model-name substrings: a route named `minimax-m2` on a relay is a model label,
* not proof that its account is MiniMax official.
*/
const EXACT_SOURCE_PROVIDER_IDS = /* @__PURE__ */ new Map([
	["siliconflow", "siliconflow"],
	["siliconflow-cn", "siliconflow"],
	["siliconflow-com", "siliconflow"],
	["minimax", "minimax"],
	["minimax-cn", "minimax"],
	["minimax-io", "minimax"],
	["stepfun", "stepfun"],
	["stepfun-cn", "stepfun"],
	["stepfun-ai", "stepfun"]
]);
const HOST_HINTS = [
	{
		sourceId: "deepseek",
		pattern: /(^|\.)api\.deepseek\.com$/
	},
	{
		sourceId: "zai",
		pattern: /(^|\.)(api\.z\.ai|open\.bigmodel\.cn|bigmodel\.cn)$/
	},
	{
		sourceId: "kimi",
		pattern: /(^|\.)(api\.kimi\.(com|ai)|api\.moonshot\.(cn|ai)|moonshot\.cn)$/
	},
	{
		sourceId: "opencode",
		pattern: /(^|\.)opencode\.ai$/
	},
	{
		sourceId: "sub2api",
		pattern: /(^|\.)(sub2api\.org|pincc\.ai)$/
	},
	{
		sourceId: "openrouter",
		pattern: /(^|\.)openrouter\.ai$/
	},
	{
		sourceId: "volcengine",
		pattern: /(^|\.)(volces\.com|volcengineapi\.com)$/
	},
	{
		sourceId: "siliconflow",
		pattern: /(^|\.)api\.siliconflow\.(cn|com)$/
	},
	{
		sourceId: "minimax",
		pattern: /(^|\.)(api\.minimaxi\.com|api\.minimax\.cn|api\.minimax\.io)$/
	},
	{
		sourceId: "stepfun",
		pattern: /(^|\.)api\.stepfun\.(com|ai)$/
	},
	{
		sourceId: "mimo",
		pattern: /(^|\.)xiaomimimo\.com$/
	}
];
/** Exact official API host only: OpenAI-compatible gateway names do not count. */
function isOfficialOpenAIEndpoint(baseUrl) {
	if (baseUrl === void 0) return false;
	try {
		const url = new URL(baseUrl.trim());
		return (url.protocol === "https:" || url.protocol === "http:") && url.hostname === "api.openai.com";
	} catch {
		return false;
	}
}
/**
* Official OpenAI cannot be polled, regardless of a provider's route label.
* Exact Volcengine route ids and known provider-id hints come next, then official
* endpoint hosts. Unknown custom gateways return `undefined` rather than guessing
* Sub2API or Volcengine: third-party relays rarely speak Sub2API's `/v1/usage` and
* do not own the user's official account balance. A genuine Sub2API deployment is
* matched by its route id, a known Sub2API host, or an explicit `sourceId` choice
* in settings.
*/
function suggestSourceId(providerId, baseUrl) {
	if (isOfficialOpenAIEndpoint(baseUrl)) return "openai";
	const normalized = providerId.trim().toLowerCase();
	if (VOLCENGINE_PROVIDER_IDS.has(normalized)) return "volcengine";
	if (MIMO_PROVIDER_IDS.has(normalized)) return "mimo";
	const exactSource = EXACT_SOURCE_PROVIDER_IDS.get(normalized);
	if (exactSource !== void 0) return exactSource;
	if (baseUrl !== void 0) {
		let host;
		try {
			host = new URL(baseUrl.trim()).host.toLowerCase();
		} catch {
			host = void 0;
		}
		if (host !== void 0) {
			for (const hint of HOST_HINTS) if (hint.pattern.test(host)) return hint.sourceId;
		}
	}
	for (const hint of PROVIDER_HINTS) if (hint.pattern.test(normalized)) return hint.sourceId;
	if (baseUrl === void 0) return normalized === "openai" || normalized === "openai-official" ? "openai" : void 0;
}
// src/shared/providers.ts
/**
* Parse the provider's HTTP(S) API base. Most billing adapters use only
* the origin. Path-mounted sites also need the deployment prefix.
*/
function httpEndpoint(url) {
	if (url === void 0) return void 0;
	try {
		const parsed = new URL(url.trim());
		return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed : void 0;
	} catch {
		return;
	}
}
function originOf$3(url) {
	return httpEndpoint(url)?.origin;
}
/** Path-bearing endpoint shared by the host and client. Never carry URL credentials or query values. */
function endpointHintOf(value) {
	const url = httpEndpoint(value);
	return url === void 0 ? void 0 : url.origin + url.pathname;
}
/** New API strips exactly one trailing /v1. Other path components identify the site. */
function newApiSiteBase(value) {
	return endpointHintOf(value)?.replace(/\/+$/, "").replace(/\/v1$/i, "");
}
/** Kimi Code and Moonshot use distinct keys and billing endpoints. */
function kimiMode(provider, endpoint) {
	const origin = originOf$3(endpoint);
	if (origin !== void 0) {
		const host = new URL(origin).hostname;
		if (host === "api.kimi.com" || host === "api.kimi.ai") return "coding-plan";
		if (host === "api.moonshot.cn" || host === "api.moonshot.ai") return "api";
	}
	return /(?:^|[^a-z])kimi[-_ ]?(?:for[-_ ]?coding|coding|code)(?:$|[^a-z])/i.test(provider) ? "coding-plan" : "api";
}
/** MiMo Token Plan lives on its own origin/key line; pay-as-you-go uses the default `api` mode. */
function mimoMode(provider, endpoint) {
	const origin = originOf$3(endpoint);
	if (origin !== void 0) {
		const host = new URL(origin).hostname;
		if (host.startsWith("token-plan") && host.endsWith(".xiaomimimo.com")) return "coding-plan";
	}
	return /token[-_ ]?plan/i.test(provider) ? "coding-plan" : "api";
}
function originOfDefault(source, mode) {
	if (source === void 0) return void 0;
	return originOf$3(source.defaultBaseUrl[mode]);
}
function pathnameOf(urlString) {
	if (urlString === void 0) return void 0;
	try {
		return new URL(urlString).pathname;
	} catch {
		return;
	}
}
/**
* Volcengine coding-plan variant from inputs identical on Host and Client:
* pathname of the provider endpoint (`/api/plan` = Agent Plan, `/api/coding` = Coding Plan)
* and provider route id. `endpointHint` carries path on both sides via RPC endpointHints.
*/
function volcenginePlanVariant(provider, endpointHint) {
	const path = pathnameOf(endpointHint);
	if (path !== void 0) {
		if (path.startsWith("/api/plan")) return "agent";
		if (path.startsWith("/api/coding")) return "coding";
	}
	return /agent[-_]?plan|(?:^|[-_])afp(?:$|[-_])/i.test(provider) ? "agent" : "coding";
}
/**
* Volcengine Auto mode: plan endpoints (`/api/coding` or `/api/plan`) or plan-named
* route ids use `coding-plan`; pay-as-you-go (`/api/v3`, plain `volces` routes) keeps
* the existing `api` account-balance default.
*/
function volcengineAutoMode(provider, endpointHint) {
	const path = pathnameOf(endpointHint);
	if (path !== void 0) {
		if (path.startsWith("/api/coding") || path.startsWith("/api/plan")) return "coding-plan";
		if (path.startsWith("/api/v3")) return "api";
	}
	if (/coding|agent[-_]?plan|(?:^|[-_])afp(?:$|[-_])/i.test(provider)) return "coding-plan";
	return "api";
}
/** Official default and mirror origins declared for this source+mode in the catalog. */
function officialOriginsFor(source, mode) {
	if (source === void 0) return [];
	const listed = source.officialOrigins?.[mode];
	if (listed !== void 0) return listed;
	const fallback = originOfDefault(source, mode);
	return fallback === void 0 ? [] : [fallback];
}
/** Pure, platform-independent 32-bit FNV-1a hash (key disambiguation only, never security). */
function hash32(text, seed) {
	let hash = seed >>> 0;
	for (let index = 0; index < text.length; index += 1) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}
/**
* Canonical request base for adapters that drop the API version suffix.
*/
function baseKeyOf(value) {
	if (value === void 0) return void 0;
	const trimmed = value.trim().replace(/\/+$/, "").replace(/\/v\d+$/i, "");
	return trimmed === "" ? void 0 : trimmed;
}
/**
* Stable target/snapshot key for one account instance.
*
* An account instance is identified by source + mode + variant + effective request
* base + credential-ref identity. Signed AK/SK sources ignore profile `apiKeyEnv`
* (`ownerKeyEnv`) because their credentials never come from the inference key env.
*/
function instanceTargetKey(source, resolution, ownerKeyEnv) {
	const sourceId = resolution.sourceId;
	const mode = resolution.mode;
	const baseKey = `${sourceId}:${mode}`;
	if (mode === "account") return baseKey;
	const hasSecretPair = (source?.secretCredentialRefs?.[mode]?.length ?? 0) > 0;
	const effectiveOwnerKeyEnv = hasSecretPair ? void 0 : ownerKeyEnv;
	const base = sourceId === "newapi" ? newApiSiteBase : baseKeyOf;
	const effectiveBase = source?.fixedBaseUrl === true ? originOfDefault(source, mode) : base(resolution.baseUrl) ?? originOfDefault(source, mode);
	const officialBases = officialOriginsFor(source, mode).map(baseKeyOf);
	const onOfficialOrigin = effectiveBase !== void 0 && officialBases.includes(effectiveBase);
	const hasExplicitRef = resolution.apiKeyRef !== void 0 || resolution.secretKeyRef !== void 0;
	const defaultRef = source?.credentialRefs[mode]?.[0];
	if (onOfficialOrigin && !hasExplicitRef && !(effectiveOwnerKeyEnv !== void 0 && effectiveOwnerKeyEnv !== defaultRef) && resolution.variant === void 0) return baseKey;
	const accessRef = resolution.apiKeyRef ?? (hasSecretPair ? defaultRef : void 0);
	const secretRef = resolution.secretKeyRef ?? source?.secretCredentialRefs?.[mode]?.[0];
	const credentialIdentity = accessRef !== void 0 ? `ref:${accessRef}` : effectiveOwnerKeyEnv !== void 0 ? `env:${effectiveOwnerKeyEnv}` : mode === "admin" ? "" : `provider:${resolution.provider}`;
	const parts = [
		effectiveBase ?? "",
		resolution.variant ?? "",
		credentialIdentity,
		secretRef ?? "",
		mode === "admin" ? resolution.userId ?? "" : ""
	];
	const serialized = JSON.stringify(parts);
	return `${baseKey}:${hash32(serialized, 0x811c9dc5)}${hash32(serialized, 0x9e3779b9)}`;
}
function autoModeFor(source, provider, baseUrl, endpointHint) {
	if (source.id === "deepseek" && provider === "deepseek-account") return "account";
	if (source.id === "kimi") return kimiMode(provider, baseUrl);
	if (source.id === "mimo") return mimoMode(provider, baseUrl);
	if (source.id === "volcengine") return volcengineAutoMode(provider, endpointHint);
	return source.modes.find((mode) => mode !== "admin");
}
function withTarget(resolution, source, ownerKeyEnv) {
	if (resolution.sourceId === null || resolution.mode === null) return resolution;
	return {
		...resolution,
		key: instanceTargetKey(source, {
			...resolution,
			sourceId: resolution.sourceId,
			mode: resolution.mode
		}, ownerKeyEnv)
	};
}
/**
* Resolve one provider. `auto` picks the source the provider id (or its endpoint)
* suggests and that source's primary mode, so a provider DSH already has a key
* for starts working without touching the settings page.
*/
function resolveProvider(input) {
	const ownerKeyEnv = input.ownerKeyEnv;
	const entry = Object.hasOwn(input.config.providers, input.provider) ? input.config.providers[input.provider] : void 0;
	const accountMode = entry?.mode === "account" || (entry?.mode ?? "auto") === "auto" && input.provider === "deepseek-account";
	let sourceId = entry?.sourceId ?? suggestSourceId(input.provider, accountMode ? void 0 : entry?.baseUrl ?? input.endpointHint) ?? null;
	const declared = sourceId === "newapi" ? endpointHintOf(input.endpointHint) : originOf$3(input.endpointHint);
	const explicitBaseUrl = entry?.baseUrl;
	const baseUrl = explicitBaseUrl ?? declared;
	const apiKeyRef = entry?.apiKeyRef;
	const secretKeyRef = entry?.secretKeyRef;
	const base = {
		provider: input.provider,
		...baseUrl === void 0 ? {} : { baseUrl },
		...explicitBaseUrl === void 0 ? {} : { baseUrlPinned: true },
		...apiKeyRef === void 0 ? {} : { apiKeyRef },
		...secretKeyRef === void 0 ? {} : { secretKeyRef }
	};
	if (entry?.mode === "hidden") return {
		...base,
		sourceId: null,
		mode: null,
		reason: "hidden"
	};
	if (!(accountMode && sourceId === "deepseek") && isOfficialOpenAIEndpoint(baseUrl)) sourceId = "openai";
	if (sourceId === null) return {
		...base,
		sourceId: null,
		mode: null,
		reason: "unknown-source"
	};
	const source = input.catalog.find((candidate) => candidate.id === sourceId);
	if (source === void 0) return {
		...base,
		sourceId,
		mode: null,
		reason: "unknown-source"
	};
	if (entry?.mode === "admin" && source.modes.includes("admin")) {
		if (source.adminEditableBaseUrl !== true) return withTarget({
			provider: input.provider,
			sourceId,
			mode: "admin",
			reason: "configured",
			...source.defaultBaseUrl.admin === void 0 ? {} : { baseUrl: source.defaultBaseUrl.admin },
			baseUrlPinned: true,
			...entry.adminKeyRef === void 0 ? {} : { apiKeyRef: entry.adminKeyRef }
		}, source, ownerKeyEnv);
		if (source.adminOfficialOrigins !== void 0 && source.adminOfficialOrigins.length > 0) {
			const requestedOrigin = originOf$3(entry.baseUrl ?? input.endpointHint);
			const mappedOrigin = requestedOrigin === void 0 ? void 0 : source.adminOriginMap?.[requestedOrigin] ?? requestedOrigin;
			const adminBaseUrl = mappedOrigin !== void 0 && source.adminOfficialOrigins.includes(mappedOrigin) ? mappedOrigin : source.defaultBaseUrl.admin;
			return withTarget({
				provider: input.provider,
				sourceId,
				mode: "admin",
				reason: "configured",
				...adminBaseUrl === void 0 ? {} : { baseUrl: adminBaseUrl },
				baseUrlPinned: true,
				...entry.adminKeyRef === void 0 ? {} : { apiKeyRef: entry.adminKeyRef }
			}, source, ownerKeyEnv);
		}
		const adminBaseUrl = baseUrl;
		if (adminBaseUrl === void 0 || adminBaseUrl.trim() === "") return {
			provider: input.provider,
			sourceId,
			mode: null,
			reason: "needs-endpoint"
		};
		return withTarget({
			provider: input.provider,
			sourceId,
			mode: "admin",
			reason: "configured",
			baseUrl: adminBaseUrl,
			baseUrlPinned: true,
			...entry.adminKeyRef === void 0 ? {} : { apiKeyRef: entry.adminKeyRef },
			...entry.userId === void 0 ? {} : { userId: entry.userId }
		}, source, ownerKeyEnv);
	}
	if (entry?.mode === "admin") return {
		...base,
		sourceId,
		mode: null,
		reason: "unsupported"
	};
	if (source.unavailable !== void 0) return {
		...base,
		sourceId,
		mode: null,
		reason: "capability-unavailable"
	};
	if (entry?.mode === "api" || entry?.mode === "account" || entry?.mode === "coding-plan") {
		if (!source.modes.includes(entry.mode)) return {
			...base,
			sourceId,
			mode: null,
			reason: "unsupported"
		};
		const variant = sourceId === "volcengine" && entry.mode === "coding-plan" ? { variant: volcenginePlanVariant(input.provider, input.endpointHint) } : {};
		return withTarget({
			...base,
			...variant,
			sourceId,
			mode: entry.mode,
			reason: "configured"
		}, source, ownerKeyEnv);
	}
	if (source.requiresBaseUrl && baseUrl === void 0) return {
		...base,
		sourceId,
		mode: null,
		reason: "needs-endpoint"
	};
	const mode = autoModeFor(source, input.provider, baseUrl, input.endpointHint);
	if (mode === void 0 || !source.modes.includes(mode)) return {
		...base,
		sourceId,
		mode: null,
		reason: "unsupported"
	};
	const variant = sourceId === "volcengine" && mode === "coding-plan" ? { variant: volcenginePlanVariant(input.provider, input.endpointHint) } : {};
	return withTarget({
		...base,
		...variant,
		sourceId,
		mode,
		reason: "auto"
	}, source, ownerKeyEnv);
}
// src/host/sources/kimi.ts
const MOONSHOT_BASE_URL = "https://api.moonshot.cn";
const KIMI_CODE_BASE_URL = "https://api.kimi.com";
/** The Kimi Code quota endpoint rejects requests without the CLI user agent. */
const KIMI_CLI_USER_AGENT = "KimiCLI/1.6";
const WINDOW_RANK$2 = {
	"5h": 0,
	"1d": 1,
	"7d": 2,
	month: 3,
	"month-code": 4
};
function asRecord$11(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function firstFinite(candidates) {
	for (const candidate of candidates) {
		const parsed = toFiniteNumber(candidate);
		if (parsed !== void 0) return parsed;
	}
}
/**
* Moonshot's official /v1/users/me/balance fields are already in yuan.
* https://platform.kimi.com/docs/api/balance
* Amount size never changes the unit; retain the existing two-decimal rounding.
*/
function moonshotBalanceToYuan(value) {
	return Math.round(value * 100) / 100;
}
/** Used percentage from an explicit used/limit pair, or by inverting remaining. */
function percentFrom(record) {
	const limit = toFiniteNumber(record.limit);
	if (limit === void 0 || limit <= 0) return null;
	const used = toFiniteNumber(record.used);
	if (used !== void 0 && used >= 0) return clampPercent(Math.min(1, used / limit) * 100);
	const remaining = toFiniteNumber(record.remaining);
	if (remaining !== void 0 && remaining >= 0 && remaining <= limit) return clampPercent((limit - remaining) / limit * 100);
	return null;
}
/** `{ duration: 5, timeUnit: 'hour' }` -> `5h`, and weekly variants -> `7d`. */
function windowIdFrom(window) {
	if (window === void 0) return void 0;
	const unit = typeof window.timeUnit === "string" ? window.timeUnit.trim().toLowerCase().replace(/^time_unit_/, "") : "";
	const duration = toFiniteNumber(window.duration);
	if (unit === "" || duration === void 0 || duration <= 0) return void 0;
	if (unit.startsWith("hour")) return duration % 24 === 0 ? `${duration / 24}d` : `${duration}h`;
	if (unit.startsWith("day")) return duration === 7 ? "7d" : `${duration}d`;
	if (unit.startsWith("week")) return duration === 1 ? "7d" : `${duration * 7}d`;
	if (unit.startsWith("minute")) return windowIdFrom({
		duration: duration / 60,
		timeUnit: "hour"
	});
	if (unit.startsWith("month")) return "30d";
	return `${duration}${unit.slice(0, 4)}`;
}
function sortWindows$2(windows) {
	return [...windows].sort((a, b) => (WINDOW_RANK$2[a.id] ?? 99) - (WINDOW_RANK$2[b.id] ?? 99));
}
/** `GET /v1/users/me/balance` — pay-as-you-go wallet, CNY. */
function parseMoonshotBalance(payload) {
	const root = asRecord$11(payload);
	rejectErrorEnvelope(root);
	const nested = root === void 0 ? void 0 : asRecord$11(root.data);
	const value = firstFinite([
		root?.available_balance,
		root?.balance,
		root?.cash_balance,
		nested?.available_balance,
		nested?.balance
	]);
	if (value === void 0 || value < 0) throw new SourceError("parse", "Moonshot balance response contains no usable balance field");
	return {
		balances: [{
			amount: moonshotBalanceToYuan(value),
			currency: "CNY"
		}],
		windows: []
	};
}
function rejectErrorEnvelope(root) {
	if (root?.error != null || root?.status === false || root?.code !== void 0 && root.code !== 0 && root.code !== "0") throw new SourceError("parse", "Kimi response contains an API error");
}
/**
* `GET /coding/v1/usages` — Kimi Code subscription. The top-level `usage` is the
* weekly quota in legacy responses; `limits[]` carries rolling windows. Current
* official client reads ratio pools in `usages` (see docs/adapters.md).
*/
function parseKimiCodeUsage(payload) {
	const root = asRecord$11(payload);
	if (root === void 0) throw new SourceError("parse", "Kimi Code usage response is not a JSON object");
	rejectErrorEnvelope(root);
	const found = /* @__PURE__ */ new Map();
	const usages = asRecord$11(root.usages);
	for (const [field, id] of [
		["limit_5h", "5h"],
		["limit_7d", "7d"],
		["limit_month_total", "month"],
		["limit_month_code", "month-code"]
	]) {
		const pool = asRecord$11(usages?.[field]);
		const ratio = toFiniteNumber(pool?.used_ratio);
		if (ratio === void 0 || ratio < 0) continue;
		const usedPercent = clampPercent(Math.min(1, ratio) * 100);
		const resetsAt = normalizeResetAt(pool?.reset_time);
		found.set(id, resetsAt === void 0 ? {
			id,
			usedPercent
		} : {
			id,
			usedPercent,
			resetsAt
		});
	}
	const usage = asRecord$11(root.usage);
	if (usage !== void 0) {
		const usedPercent = percentFrom(usage);
		if (usedPercent !== null && !found.has("7d")) {
			const resetsAt = normalizeResetAt(usage.resetTime ?? usage.reset_at ?? usage.resetsAt);
			found.set("7d", resetsAt === void 0 ? {
				id: "7d",
				usedPercent
			} : {
				id: "7d",
				usedPercent,
				resetsAt
			});
		}
	}
	const limits = Array.isArray(root.limits) ? root.limits : [];
	for (const raw of limits) {
		const row = asRecord$11(raw);
		const detail = row === void 0 ? void 0 : asRecord$11(row.detail);
		if (detail === void 0) continue;
		const usedPercent = percentFrom(detail);
		if (usedPercent === null) continue;
		const id = windowIdFrom(asRecord$11(row?.window));
		if (id === void 0 || found.has(id)) continue;
		const resetsAt = normalizeResetAt(detail.resetTime ?? detail.reset_at ?? detail.resetsAt);
		found.set(id, resetsAt === void 0 ? {
			id,
			usedPercent
		} : {
			id,
			usedPercent,
			resetsAt
		});
	}
	if (found.size === 0) throw new SourceError("parse", "Kimi Code usage response contains no usable quota window");
	return {
		balances: [],
		windows: sortWindows$2(found.values())
	};
}
/**
* Kimi / Moonshot. One vendor, two very different readings: the pay-as-you-go
* wallet in API mode (`api.moonshot.cn`) and the Kimi Code subscription windows in
* coding-plan mode (`api.kimi.com`).
*/
const kimi = {
	id: "kimi",
	displayName: "Kimi / Moonshot",
	modes: ["api", "coding-plan"],
	credentialRefs(mode) {
		return mode === "coding-plan" ? [
			"KIMI_CODING_API_KEY",
			"KIMI_API_KEY",
			"MOONSHOT_API_KEY"
		] : ["MOONSHOT_API_KEY", "KIMI_API_KEY"];
	},
	officialOrigins: {
		api: ["https://api.moonshot.cn", "https://api.moonshot.ai"],
		"coding-plan": ["https://api.kimi.com", "https://api.kimi.ai"]
	},
	defaultBaseUrl(mode) {
		return mode === "coding-plan" ? KIMI_CODE_BASE_URL : MOONSHOT_BASE_URL;
	},
	request(input) {
		const codingPlan = input.mode === "coding-plan";
		const normalized = normalizeBaseUrl(input.baseUrl) ?? (codingPlan ? KIMI_CODE_BASE_URL : MOONSHOT_BASE_URL);
		const base = codingPlan ? normalized.replace(/\/coding$/i, "") : normalized;
		return {
			url: codingPlan ? `${base}/coding/v1/usages` : `${base}/v1/users/me/balance`,
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				accept: "application/json",
				...codingPlan ? { "user-agent": KIMI_CLI_USER_AGENT } : {}
			}
		};
	},
	parse(payload, mode) {
		return mode === "coding-plan" ? parseKimiCodeUsage(payload) : parseMoonshotBalance(payload);
	}
};
// src/host/sources/opencode.ts
const DEFAULT_BASE_URL$1 = "https://opencode.ai";
const QUOTA_PATH$1 = "/zen/go/v1/usage";
/**
* Cloudflare fronts opencode.ai and answers a non-browser agent with error 1010
* (a flat 403), so the quota request has to present a real Chrome user agent.
*/
const BROWSER_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/**
* The quota endpoint lives under `/zen/go/v1`. A provider profile declares its
* `baseURL` as the *API* base (`https://opencode.ai/zen/go/v1`), the settings page can
* pin that same string, and a user can paste the documented URL in full — so the base
* can arrive already carrying any suffix of our own path. `normalizeBaseUrl` has
* already dropped a trailing `/vN`; drop whatever of `/zen/go`, `/vN` and `/usage`
* remains, or the path would be appended to itself.
*/
function endpointOrigin(value) {
	return (normalizeBaseUrl(value) ?? DEFAULT_BASE_URL$1).replace(/\/zen\/go(?:\/v\d+)?(?:\/usage)?$/i, "");
}
function asRecord$10(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/**
* The Go plan names its windows by cadence. `rolling` is the 5-hour window,
* `weekly` the 7-day one, and `monthly` the 30-day one — the same canonical ids
* the status line already orders and localises.
*/
const WINDOW_IDS = [
	["rolling", "5h"],
	["weekly", "7d"],
	["monthly", "30d"]
];
function parseUsage(payload) {
	const root = asRecord$10(payload);
	if (root === void 0) throw new SourceError("parse", "OpenCode usage response is not a JSON object");
	const usage = asRecord$10(root.usage) ?? asRecord$10(asRecord$10(root.data)?.usage);
	if (usage === void 0) throw new SourceError("parse", "OpenCode usage response carries no usage windows");
	const windows = [];
	for (const [key, id] of WINDOW_IDS) {
		const entry = asRecord$10(usage[key]);
		if (entry === void 0) continue;
		const percent = toFiniteNumber(entry.percent);
		if (percent === void 0) continue;
		const usedPercent = clampPercent(percent);
		const resetsAt = normalizeResetAt(entry.resetsAt);
		windows.push(resetsAt === void 0 ? {
			id,
			usedPercent
		} : {
			id,
			usedPercent,
			resetsAt
		});
	}
	if (windows.length === 0) throw new SourceError("parse", "OpenCode usage response contains no usable quota window");
	return {
		balances: [],
		windows
	};
}
const opencode = {
	id: "opencode",
	displayName: "OpenCode Zen Go",
	modes: ["coding-plan"],
	credentialRefs: () => ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"],
	defaultBaseUrl: () => DEFAULT_BASE_URL$1,
	request(input) {
		return {
			url: `${endpointOrigin(input.baseUrl)}${QUOTA_PATH$1}`,
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				accept: "application/json",
				"user-agent": BROWSER_USER_AGENT
			}
		};
	},
	parse(payload, _mode) {
		return parseUsage(payload);
	}
};
// src/shared/period.ts
/** UTC calendar-month start, independent of the Host/Client local time zone. */
function utcMonthStart(now) {
	const date = new Date(now);
	return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}
// src/host/sources/openai.ts
const BASE_URL = "https://api.openai.com";
const DAY = 86400;
const MAX_PAGES = 64;
function period(input) {
	const now = input?.now;
	if (input?.mode !== "admin" || typeof now !== "number" || !Number.isFinite(now) || now < 0 || !Number.isFinite(new Date(now).getTime())) throw new SourceError("config", "OpenAI organization costs require admin mode and a reporting instant");
	const monthStart = utcMonthStart(now);
	const date = new Date(monthStart);
	const monthEnd = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
	if (!Number.isFinite(monthEnd)) throw new SourceError("config", "Invalid OpenAI reporting month");
	return {
		monthStart,
		monthEnd,
		start: monthStart / 1e3,
		end: Math.floor(now / 1e3)
	};
}
function invalid() {
	throw new SourceError("parse", "Invalid OpenAI organization costs response");
}
function object(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) invalid();
	return value;
}
/** Daily buckets may end at the captured instant or the next UTC midnight. */
function amountOf(data, range, seen) {
	let total = 0;
	let count = 0;
	for (const raw of data) {
		const bucket = object(raw);
		const start = bucket.start_time;
		const end = bucket.end_time;
		if (bucket.object !== "bucket" || typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start % DAY !== 0 || start < range.start || start >= range.end || end <= start || end > start + DAY || end !== start + DAY && end !== range.end || end > range.monthEnd / 1e3 || seen.has(start) || !Array.isArray(bucket.results)) invalid();
		seen.add(start);
		for (const rawRow of bucket.results) {
			const row = object(rawRow);
			if (row.object !== "organization.costs.result") invalid();
			const amount = object(row.amount);
			if (typeof amount.value !== "number" || !Number.isFinite(amount.value) || amount.currency !== "USD" && amount.currency !== "usd") invalid();
			total += amount.value;
			count += 1;
			if (!Number.isFinite(total)) invalid();
		}
	}
	return count === 0 ? null : total;
}
function page(payload) {
	const root = object(payload);
	if (root.object !== "page" || !Array.isArray(root.data) || typeof root.has_more !== "boolean") invalid();
	const next = root.next_page;
	if (root.has_more ? typeof next !== "string" || next.length === 0 : next !== null) invalid();
	return {
		data: root.data,
		has_more: root.has_more,
		next_page: next
	};
}
const openai = {
	id: "openai",
	displayName: "OpenAI",
	modes: ["admin"],
	credentialRefs: () => [],
	defaultBaseUrl: () => BASE_URL,
	request(input) {
		const range = period(input);
		if (range.end <= range.start) throw new SourceError("config", "OpenAI reporting interval is empty");
		const url = new URL("/v1/organization/costs", BASE_URL);
		url.searchParams.set("start_time", String(range.start));
		url.searchParams.set("bucket_width", "1d");
		url.searchParams.set("limit", "31");
		return {
			url: url.href,
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				accept: "application/json"
			},
			redirect: "error"
		};
	},
	parse(payload, mode, input) {
		if (mode !== "admin") throw new SourceError("config", "OpenAI organization costs require admin mode");
		const range = period(input);
		const complete = page(payload);
		if (complete.has_more) invalid();
		return {
			balances: [],
			windows: [],
			currentMonthSpend: {
				amount: amountOf(complete.data, range, /* @__PURE__ */ new Set()),
				currency: "USD",
				scope: "organization",
				monthStart: range.monthStart,
				monthEnd: range.monthEnd
			}
		};
	}
};
function active(signal) {
	if (signal?.aborted === true) throw new SourceError("network", "OpenAI organization costs request aborted");
}
/** One bounded, atomic organization-costs read; no generic pagination protocol. */
async function readOpenAICosts(input, fetchPage, signal) {
	try {
		active(signal);
		const captured = { ...input };
		const range = period(captured);
		const complete = {
			object: "page",
			data: [],
			has_more: false,
			next_page: null
		};
		if (range.end > range.start) {
			const first = openai.request(captured);
			const cursors = /* @__PURE__ */ new Set();
			const buckets = /* @__PURE__ */ new Set();
			let request = first;
			for (let index = 0;; index += 1) {
				active(signal);
				const payload = await fetchPage(request);
				active(signal);
				const current = page(payload);
				amountOf(current.data, range, buckets);
				complete.data.push(...current.data);
				if (!current.has_more) break;
				const cursor = current.next_page;
				if (index + 1 >= MAX_PAGES || cursors.has(cursor)) invalid();
				cursors.add(cursor);
				const url = new URL(first.url);
				url.searchParams.set("page", cursor);
				request = {
					...first,
					url: url.href
				};
			}
		}
		active(signal);
		const reading = openai.parse(complete, "admin", captured);
		active(signal);
		return reading;
	} catch (error) {
		throw new SourceError(error instanceof SourceError ? error.kind : "network", "OpenAI organization costs request failed");
	}
}
// src/host/sources/newapi.ts
/**
* New API (and compatible One API forks) speaks two different usage dialects on
* the same origin:
*
* - `api` (inference key): OpenAI-style billing endpoints
*   `/dashboard/billing/subscription` (`hard_limit_usd`, USD) and
*   `/dashboard/billing/usage` (`total_usage`, cents). These describe **this
*   key's allowance**, not the whole site wallet. `hard_limit_usd >= 1e8` is New
*   API's "unlimited" sentinel — we never turn it into a fake balance, and report
*   the used amount instead.
* - `admin` (explicit access token + numeric user ID): `/api/user/self` reports
*   the **account wallet** (`quota` in site quota units). `/api/status` (public)
*   supplies `quota_per_unit` and the display currency/exchange rate so a CNY
*   site or a custom `quota_per_unit` is not mislabeled as 500000-per-USD.
*/
const DEFAULT_QUOTA_PER_UNIT = 5e5;
const UNLIMITED_HARD_LIMIT_USD = 1e8;
const USER_ID_PATTERN = /^\d{1,20}$/;
const DEFAULT_NEW_API_POLICY = {
	quotaPerUnit: DEFAULT_QUOTA_PER_UNIT,
	currency: "USD",
	usdRate: 1
};
function asRecord$9(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function isFiniteNumber(value) {
	if (typeof value === "number") return Number.isFinite(value) ? value : void 0;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : void 0;
	}
}
/**
* Instance base URL for New API endpoints: keeps a sub-path deployment prefix
* (e.g. `https://host/newapi`), strips trailing slashes and a trailing `/v1`, and
* refuses official OpenAI so access tokens can never go there.
*/
function siteBase(baseUrl) {
	if (baseUrl === void 0 || baseUrl.trim() === "") throw new SourceError("config", "New API requires the endpoint of your instance");
	const base = newApiSiteBase(baseUrl);
	if (base === void 0) throw new SourceError("config", "Invalid New API endpoint URL");
	if (new URL(base).hostname.replace(/\.$/, "") === "api.openai.com") throw new SourceError("config", "Official OpenAI endpoints are not a New API source");
	return base;
}
/**
* Narrow auth-only patterns for New API's HTTP-200 `{ success: false, message }`
* envelope (e.g. "未登录" / unauthorized). Matched ONLY to pick the failure kind
* and the Bearer retry; the server message itself is never echoed.
*/
function isAuthEnvelopeMessage(value) {
	if (typeof value !== "string") return false;
	return /未登录|登录已过期|无权进行此操作|unauthorized|invalid access token|access token is invalid|authentication required/i.test(value);
}
function parseNewApiStatusPolicy(payload) {
	const root = asRecord$9(payload);
	if (root === void 0 || root.success === false) throw new SourceError("parse", "Invalid New API status response");
	const data = asRecord$9(root.data) ?? root;
	const rawUnit = isFiniteNumber(data.quota_per_unit);
	const quotaPerUnit = rawUnit !== void 0 && rawUnit > 0 ? rawUnit : DEFAULT_QUOTA_PER_UNIT;
	const displayType = data.quota_display_type;
	if (displayType === void 0 || displayType === "USD") return {
		quotaPerUnit,
		currency: "USD",
		usdRate: 1
	};
	if (displayType === "CNY") {
		const rawRate = isFiniteNumber(data.usd_exchange_rate);
		if (rawRate === void 0 || rawRate <= 0) throw new SourceError("parse", "New API CNY status is missing a valid usd_exchange_rate");
		return {
			quotaPerUnit,
			currency: "CNY",
			usdRate: rawRate
		};
	}
	throw new SourceError("parse", "Unsupported New API quota_display_type");
}
/** Pure parser for `/api/user/self` account wallet given a site's unit policy. */
function parseNewApiAccount(payload, policy = DEFAULT_NEW_API_POLICY) {
	const root = asRecord$9(payload);
	if (root === void 0) throw new SourceError("parse", "New API user response is not a JSON object");
	if (root.success === false) {
		const authFailure = isAuthEnvelopeMessage(root.message ?? root.msg);
		throw new SourceError(authFailure ? "auth" : "http", authFailure ? "New API access token rejected" : "New API account query returned an error");
	}
	const quota = isFiniteNumber((asRecord$9(root.data) ?? root).quota);
	if (quota === void 0) throw new SourceError("parse", "New API user response is missing quota");
	const amount = quota / policy.quotaPerUnit * policy.usdRate;
	if (!Number.isFinite(amount)) throw new SourceError("parse", "New API account balance is not finite");
	return {
		balances: [{
			amount,
			currency: policy.currency
		}],
		windows: []
	};
}
/** Pure merger for the two billing payloads of one inference key. */
function parseNewApiToken(subscriptionPayload, usagePayload) {
	const subscription = asRecord$9(subscriptionPayload);
	const usage = asRecord$9(usagePayload);
	if (subscription === void 0 || usage === void 0) throw new SourceError("parse", "New API billing responses must be JSON objects");
	const envelopeMessage = subscription.message ?? subscription.msg ?? usage.message ?? usage.msg;
	if (subscription.success === false || usage.success === false || subscription.error != null || usage.error != null) {
		if (isAuthEnvelopeMessage(envelopeMessage)) throw new SourceError("auth", "New API key rejected");
		throw new SourceError("http", "New API billing query returned an error");
	}
	const hardLimit = isFiniteNumber(subscription.hard_limit_usd);
	const totalUsageCents = isFiniteNumber(usage.total_usage);
	if (hardLimit === void 0 || totalUsageCents === void 0) throw new SourceError("parse", "New API billing response is missing hard_limit_usd or total_usage");
	const used = totalUsageCents / 100;
	if (!Number.isFinite(used)) throw new SourceError("parse", "New API key usage is not finite");
	if (hardLimit >= UNLIMITED_HARD_LIMIT_USD) return {
		balances: [],
		windows: [],
		tokenUsage: {
			amount: used,
			currency: "USD"
		}
	};
	return {
		balances: [{
			amount: hardLimit - used,
			currency: "USD"
		}],
		windows: []
	};
}
function userRequest(base, accessToken, userId, bearer) {
	return {
		url: `${base}/api/user/self`,
		headers: {
			authorization: bearer ? `Bearer ${accessToken}` : accessToken,
			"New-Api-User": userId,
			accept: "application/json"
		},
		redirect: "error"
	};
}
function billingRequest(base, prefix, resource, apiKey) {
	return {
		url: `${base}${prefix}/dashboard/billing/${resource}`,
		headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		},
		redirect: "error"
	};
}
function ensureActive$1(signal) {
	if (signal?.aborted === true) throw new SourceError("network", "request aborted");
}
function isHttp404(error) {
	return error instanceof SourceError && error.kind === "http" && error.message === "HTTP 404";
}
function isAuthFailure(error) {
	return error instanceof SourceError && error.kind === "auth";
}
/**
* Multi-request New API read executed through the host's bounded fetch callback
* (shared deadline, `redirect: 'error'`, 1 MiB cap, abort propagation, safe JSON
* errors). Pure payload interpretation lives in the parsers above.
*/
async function readNewApiUsage(input, fetchPage, signal) {
	ensureActive$1(signal);
	try {
		const base = siteBase(input.baseUrl);
		if (input.mode === "admin") {
			const accessToken = input.apiKey.trim();
			const userId = input.userId?.trim() ?? "";
			if (accessToken === "") throw new SourceError("config", "New API access token is required for admin mode");
			if (!USER_ID_PATTERN.test(userId)) throw new SourceError("config", "New API user ID must be digits");
			const statusPayload = await fetchPage({
				url: `${base}/api/status`,
				headers: { accept: "application/json" },
				redirect: "error"
			});
			ensureActive$1(signal);
			const policy = parseNewApiStatusPolicy(statusPayload);
			try {
				const payload = await fetchPage(userRequest(base, accessToken, userId, false));
				ensureActive$1(signal);
				return parseNewApiAccount(payload, policy);
			} catch (error) {
				ensureActive$1(signal);
				if (!isAuthFailure(error)) throw error;
			}
			const retryPayload = await fetchPage(userRequest(base, accessToken, userId, true));
			ensureActive$1(signal);
			return parseNewApiAccount(retryPayload, policy);
		}
		for (const prefix of ["", "/v1"]) {
			ensureActive$1(signal);
			try {
				const subscription = await fetchPage(billingRequest(base, prefix, "subscription", input.apiKey));
				ensureActive$1(signal);
				const usage = await fetchPage(billingRequest(base, prefix, "usage", input.apiKey));
				ensureActive$1(signal);
				return parseNewApiToken(subscription, usage);
			} catch (error) {
				ensureActive$1(signal);
				if (!isHttp404(error) || prefix === "/v1") throw error;
			}
		}
		throw new SourceError("http", "New API billing endpoint not found");
	} catch (error) {
		ensureActive$1(signal);
		if (error instanceof SourceError) throw error;
		throw new SourceError("network", "New API request failed");
	}
}
const newapi = {
	id: "newapi",
	displayName: "New API",
	modes: ["api", "admin"],
	requiresBaseUrl: true,
	adminEditableBaseUrl: true,
	adminRequiresUserId: true,
	credentialRefs: (mode) => mode === "admin" ? [] : ["NEW_API_API_KEY"],
	defaultBaseUrl: () => void 0,
	request(input) {
		const base = siteBase(input.baseUrl);
		if (input.mode === "admin") {
			const userId = input.userId?.trim() ?? "";
			if (!USER_ID_PATTERN.test(userId)) throw new SourceError("config", "New API user ID must be digits");
			return userRequest(base, input.apiKey, userId, false);
		}
		return billingRequest(base, "", "subscription", input.apiKey);
	},
	parse(payload, mode, _input) {
		if (mode === "admin") return parseNewApiAccount(payload, DEFAULT_NEW_API_POLICY);
		const root = asRecord$9(payload);
		if (root === void 0 || !("subscription" in root) || !("usage" in root)) throw new SourceError("parse", "New API key mode expects combined subscription and usage payloads");
		return parseNewApiToken(root.subscription, root.usage);
	}
};
// src/host/sources/openrouter.ts
/**
* `GET https://openrouter.ai/api/v1/credits` answers `{ "data": { "total_credits": 20,
* "total_usage": 15.04 } }` and one credit is one USD. The endpoint reports account-wide
* lifetime totals only: no currency split, no grant wallet and no quota windows, so the
* reading is the single remaining amount. The account may go negative (OpenRouter then
* answers 402), and a negative remainder is kept as-is rather than clamped so the status
* line shows the debt. Older documentation spells the same figures `limit` / `usage` /
* `limit_remaining`; those shapes are accepted too, and a payload with none of them is a
* `parse` failure rather than an invented zero. The sibling `GET /api/v1/key` is read as a
* supplement only for `free_model_daily_requests` (used/limit, resetting at the next UTC
* midnight); every other field of that response — `creator_user_id`, `workspace_id` and the
* rest of the account identity — is discarded in the Host and never reaches the reading or
* RPC. Shape verified against the live API on 2026-12-31.
*
* Like every adapter here, this one receives the provider endpoint's ORIGIN as
* `baseUrl` (`resolveProvider` keeps only `originOf(endpoint)`), so the default base is
* `https://openrouter.ai` and the path carries the whole `/api/v1` prefix. An explicit
* endpoint override that still ends in `/api` or `/api/v1` is folded back to the origin
* first so the prefix is never doubled.
*/
const DEFAULT_BASE_URL = "https://openrouter.ai";
const CREDITS_PATH = "/api/v1/credits";
const KEY_PATH = "/api/v1/key";
const FREE_WINDOW_ID = "free-day";
function asRecord$8(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** The origin the credits path hangs off, whether given as origin, `…/api` or `…/api/v1`. */
function creditsOrigin(baseUrl) {
	return (normalizeBaseUrl(baseUrl) ?? DEFAULT_BASE_URL).replace(/\/api$/i, "");
}
/** Remaining credits from whichever documented spelling the payload carries. */
function remainingCredits(data) {
	const totalCredits = toFiniteNumber(data.total_credits);
	const totalUsage = toFiniteNumber(data.total_usage);
	if (totalCredits !== void 0 && totalUsage !== void 0) return totalCredits - totalUsage;
	const limitRemaining = toFiniteNumber(data.limit_remaining);
	if (limitRemaining !== void 0) return limitRemaining;
	const limit = toFiniteNumber(data.limit);
	const usage = toFiniteNumber(data.usage);
	if (limit !== void 0 && usage !== void 0) return limit - usage;
}
/** Daily free-model request quota, normalized to a one-day window. */
function freeRequestWindows(payload, now) {
	const free = asRecord$8(asRecord$8(asRecord$8(payload)?.data)?.free_model_daily_requests);
	const used = toFiniteNumber(free?.used);
	const limit = toFiniteNumber(free?.limit);
	if (free === void 0 || used === void 0 || limit === void 0 || used < 0 || limit <= 0) throw new SourceError("parse", "OpenRouter key response carries no usable free_model_daily_requests");
	const resetsAt = now !== void 0 && Number.isFinite(now) ? (Math.floor(now / 864e5) + 1) * 864e5 : void 0;
	return [{
		id: FREE_WINDOW_ID,
		usedPercent: clampPercent(used / limit * 100),
		used,
		limit,
		...resetsAt === void 0 ? {} : { resetsAt }
	}];
}
/** OpenRouter credits: one bearer token, one account-wide USD remainder. */
const openrouter = {
	id: "openrouter",
	displayName: "OpenRouter",
	modes: ["api"],
	credentialRefs: () => ["OPENROUTER_API_KEY"],
	defaultBaseUrl: () => DEFAULT_BASE_URL,
	request(input) {
		return {
			url: `${creditsOrigin(input.baseUrl)}${CREDITS_PATH}`,
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				accept: "application/json"
			}
		};
	},
	supplements(input) {
		return [{
			request: {
				url: `${creditsOrigin(input.baseUrl)}${KEY_PATH}`,
				headers: {
					authorization: `Bearer ${input.apiKey}`,
					accept: "application/json"
				}
			},
			parse: (payload, _mode, requestInput) => ({
				balances: [],
				windows: freeRequestWindows(payload, requestInput?.now)
			})
		}];
	},
	parse(payload) {
		const data = asRecord$8(asRecord$8(payload)?.data);
		const remaining = data === void 0 ? void 0 : remainingCredits(data);
		if (remaining === void 0 || !Number.isFinite(remaining)) throw new SourceError("parse", "OpenRouter credits response carries no usable total_credits / total_usage");
		return {
			balances: [{
				amount: remaining,
				currency: "USD"
			}],
			windows: []
		};
	}
};
// src/host/sources/siliconflow.ts
const CN_BASE_URL$2 = "https://api.siliconflow.cn";
const GLOBAL_BASE_URL$2 = "https://api.siliconflow.com";
const USER_INFO_PATH = "/v1/user/info";
function asRecord$7(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function originOf$2(value) {
	if (value === void 0) return void 0;
	try {
		return new URL(value).origin;
	} catch {
		return;
	}
}
function baseOf$1(baseUrl) {
	return originOf$2(baseUrl) ?? CN_BASE_URL$2;
}
function infoRequest(base, apiKey) {
	return {
		url: `${base}${USER_INFO_PATH}`,
		headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		}
	};
}
function currencyFor$1(input, data) {
	if (typeof data.currency === "string" && data.currency.trim() !== "") return data.currency.trim().toUpperCase();
	const origin = originOf$2(input?.requestUrl ?? input?.baseUrl);
	return (origin === void 0 ? "" : new URL(origin).hostname) === "api.siliconflow.com" ? "USD" : "CNY";
}
/** SiliconFlow pay-as-you-go account balance (`GET /v1/user/info`). */
const siliconflow = {
	id: "siliconflow",
	displayName: "SiliconFlow",
	modes: ["api"],
	credentialRefs: () => ["SILICONFLOW_API_KEY"],
	defaultBaseUrl: () => CN_BASE_URL$2,
	request(input) {
		return infoRequest(baseOf$1(input.baseUrl), input.apiKey);
	},
	fallbackRequests(input) {
		if (input.pinnedBaseUrl === true) return [];
		const primary = baseOf$1(input.baseUrl);
		if (primary !== CN_BASE_URL$2 && primary !== GLOBAL_BASE_URL$2) return [];
		return [infoRequest(primary === GLOBAL_BASE_URL$2 ? CN_BASE_URL$2 : GLOBAL_BASE_URL$2, input.apiKey)];
	},
	parse(payload, _mode, input) {
		const root = asRecord$7(payload);
		if (root === void 0) throw new SourceError("parse", "SiliconFlow user info response is not a JSON object");
		const data = asRecord$7(root.data);
		if (data === void 0) throw new SourceError("parse", "SiliconFlow response is missing data");
		const amount = data.totalBalance !== void 0 ? toNumber$3(data.totalBalance) : toNumber$3(data.balance);
		if (amount === void 0) throw new SourceError("parse", "SiliconFlow response carries no usable balance");
		return {
			balances: [{
				amount,
				currency: currencyFor$1(input, data)
			}],
			windows: []
		};
	}
};
function toNumber$3(value) {
	if (typeof value === "number") return Number.isFinite(value) ? value : void 0;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : void 0;
	}
}
// src/host/sources/minimax.ts
const CN_PLAN_BASE = "https://api.minimaxi.com";
const GLOBAL_PLAN_BASE = "https://api.minimax.io";
const CN_ADMIN_ORIGIN = "https://api.minimax.cn";
const GLOBAL_ADMIN_ORIGIN = "https://api.minimax.io";
const ADMIN_ORIGINS = [CN_ADMIN_ORIGIN, GLOBAL_ADMIN_ORIGIN];
const PLAN_REMAINS_PATH = "/v1/api/openplatform/coding_plan/remains";
const ADMIN_BALANCE_PATH = "/v1/admin/balance";
function asRecord$6(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function originOf$1(value) {
	if (value === void 0) return void 0;
	try {
		return new URL(value).origin;
	} catch {
		return;
	}
}
function hostOf$1(value) {
	const origin = originOf$1(value);
	return origin === void 0 ? void 0 : new URL(origin).hostname;
}
/**
* Pay-as-you-go keys (`sk-api-`) answer the coding-plan endpoint with a fake
* "100% remaining" window whose start is the query instant, so refuse them
* before any HTTP request is built (Admin balance needs a separate Admin key).
*/
function assertPlanKey(apiKey) {
	if (apiKey.trim().startsWith("sk-api-")) throw new SourceError("config", "MiniMax pay-as-you-go keys (sk-api-) have no plan quota; use Admin mode with an Admin Key for balance");
}
/**
* Official endpoint resolution: regional official hosts map to the documented
* coding-plan host (domestic `api.minimaxi.com`, international `api.minimax.io`).
* A non-official custom origin is kept as-is so an owner's key is never re-sent
* to an official host behind their back.
*/
function planTarget(baseUrl) {
	const origin = originOf$1(baseUrl);
	if (origin === GLOBAL_PLAN_BASE) return {
		base: GLOBAL_PLAN_BASE,
		mirror: CN_PLAN_BASE
	};
	if (origin === void 0 || origin === CN_PLAN_BASE || origin === "https://api.minimax.cn") return {
		base: CN_PLAN_BASE,
		mirror: GLOBAL_PLAN_BASE
	};
	return { base: origin };
}
function planRequest(base, apiKey) {
	return {
		url: `${base}${PLAN_REMAINS_PATH}`,
		headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json",
			"content-type": "application/json"
		}
	};
}
function adminRequest(input) {
	const origin = originOf$1(input.baseUrl);
	return {
		url: `${origin !== void 0 && ADMIN_ORIGINS.includes(origin) ? origin : GLOBAL_ADMIN_ORIGIN}${ADMIN_BALANCE_PATH}`,
		headers: {
			authorization: `Bearer ${input.apiKey}`,
			accept: "application/json"
		},
		redirect: "error"
	};
}
function toNumber$2(value) {
	if (typeof value === "number") return Number.isFinite(value) ? value : void 0;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : void 0;
	}
}
function parsePlanWindows(payload) {
	const root = asRecord$6(payload);
	if (root === void 0) throw new SourceError("parse", "MiniMax plan response is not a JSON object");
	const baseResp = asRecord$6(root.base_resp);
	if (baseResp !== void 0) {
		const statusCode = toNumber$2(baseResp.status_code);
		if (statusCode !== void 0 && statusCode !== 0) throw new SourceError("http", `MiniMax plan API error ${statusCode}`);
	}
	const general = (Array.isArray(root.model_remains) ? root.model_remains : []).map(asRecord$6).find((item) => item?.model_name === "general");
	if (general === void 0) throw new SourceError("parse", "MiniMax plan response has no general model quota");
	const windows = [];
	const intervalRemaining = toNumber$2(general.current_interval_remaining_percent);
	if (intervalRemaining !== void 0) {
		const resetsAt = normalizeResetAt(general.end_time);
		windows.push({
			id: "5h",
			usedPercent: clampPercent(100 - intervalRemaining),
			...resetsAt === void 0 ? {} : { resetsAt }
		});
	}
	const weeklyStatus = toNumber$2(general.current_weekly_status);
	const weeklyRemaining = toNumber$2(general.current_weekly_remaining_percent);
	if ((weeklyStatus === 1 || weeklyStatus === 2) && weeklyRemaining !== void 0) {
		const resetsAt = normalizeResetAt(general.weekly_end_time);
		windows.push({
			id: "7d",
			usedPercent: clampPercent(100 - weeklyRemaining),
			...resetsAt === void 0 ? {} : { resetsAt }
		});
	}
	if (windows.length === 0) throw new SourceError("parse", "MiniMax plan response contains no usable quota window");
	return windows;
}
function parseAdminBalance(payload, input) {
	const root = asRecord$6(payload);
	if (root === void 0) throw new SourceError("parse", "MiniMax balance response is not a JSON object");
	const baseResp = asRecord$6(root.base_resp);
	if (baseResp !== void 0) {
		const statusCode = toNumber$2(baseResp.status_code);
		if (statusCode !== void 0 && statusCode !== 0) throw new SourceError("http", `MiniMax balance API error ${statusCode}`);
	}
	const amount = toNumber$2(root.available_amount);
	if (amount === void 0) throw new SourceError("parse", "MiniMax balance response is missing available_amount");
	const currency = typeof root.currency === "string" && root.currency.trim() !== "" ? root.currency.trim().toUpperCase() : hostOf$1(input?.requestUrl ?? input?.baseUrl) === CN_ADMIN_ORIGIN.replace("https://", "") ? "CNY" : "USD";
	const toppedUp = toNumber$2(root.cash_balance);
	const granted = toNumber$2(root.voucher_balance);
	return {
		balances: [{
			amount,
			currency,
			...granted === void 0 ? {} : { granted },
			...toppedUp === void 0 ? {} : { toppedUp }
		}],
		windows: []
	};
}
const minimax = {
	id: "minimax",
	displayName: "MiniMax",
	modes: ["coding-plan", "admin"],
	credentialRefs: (mode) => mode === "admin" ? [] : ["MINIMAX_API_KEY"],
	defaultBaseUrl: (mode) => mode === "admin" ? GLOBAL_ADMIN_ORIGIN : CN_PLAN_BASE,
	officialOrigins: { "coding-plan": [
		"https://api.minimaxi.com",
		"https://api.minimax.cn",
		"https://api.minimax.io"
	] },
	adminEditableBaseUrl: true,
	adminOfficialOrigins: ADMIN_ORIGINS,
	adminOriginMap: { "https://api.minimaxi.com": CN_ADMIN_ORIGIN },
	request(input) {
		if (input.mode === "admin") return adminRequest(input);
		assertPlanKey(input.apiKey);
		return planRequest(planTarget(input.baseUrl).base, input.apiKey);
	},
	fallbackRequests(input) {
		if (input.mode === "admin" || input.pinnedBaseUrl === true || input.apiKey.trim().startsWith("sk-api-")) return [];
		const target = planTarget(input.baseUrl);
		return target.mirror === void 0 ? [] : [planRequest(target.mirror, input.apiKey)];
	},
	parse(payload, mode, input) {
		if (mode === "admin") return parseAdminBalance(payload, input);
		return {
			balances: [],
			windows: parsePlanWindows(payload)
		};
	}
};
// src/host/sources/stepfun.ts
const CN_BASE_URL$1 = "https://api.stepfun.com";
const GLOBAL_BASE_URL$1 = "https://api.stepfun.ai";
function asRecord$5(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function originOf(value) {
	if (value === void 0) return void 0;
	try {
		return new URL(value).origin;
	} catch {
		return;
	}
}
function baseOf(baseUrl) {
	return originOf(baseUrl) ?? CN_BASE_URL$1;
}
function requestFor(base, mode, apiKey) {
	return {
		url: `${base}${mode === "coding-plan" ? "/step_plan/v1/usage" : "/v1/accounts"}`,
		headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		}
	};
}
function nonNegative(value) {
	const parsed = toNumber$1(value);
	return parsed !== void 0 && parsed >= 0 ? parsed : void 0;
}
function toNumber$1(value) {
	if (typeof value === "number") return Number.isFinite(value) ? value : void 0;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : void 0;
	}
}
/** Step Plan 0..100 `used_percent` is already a percentage (0.5 means 0.5%, not 50%). */
function stepPercent(value) {
	const parsed = toNumber$1(value);
	return parsed !== void 0 && parsed >= 0 && parsed <= 100 ? clampPercent(parsed) : void 0;
}
function positiveMs(value) {
	const ms = toNumber$1(value);
	return ms !== void 0 && ms > 0 ? ms : void 0;
}
function currencyFor(baseUrl, root) {
	if (typeof root.currency === "string" && root.currency.trim() !== "") return root.currency.trim().toUpperCase();
	return hostOf(baseUrl) === "api.stepfun.ai" ? "USD" : "CNY";
}
function hostOf(value) {
	const origin = originOf(value);
	return origin === void 0 ? void 0 : new URL(origin).hostname;
}
function parseAccounts(payload, input) {
	const root = asRecord$5(payload);
	if (root === void 0) throw new SourceError("parse", "StepFun account response is not a JSON object");
	const balance = toNumber$1(root.balance);
	if (balance === void 0) throw new SourceError("parse", "StepFun account response is missing balance");
	const toppedUp = toNumber$1(root.total_cash_balance);
	const granted = toNumber$1(root.total_voucher_balance);
	return {
		balances: [{
			amount: balance,
			currency: currencyFor(input?.requestUrl ?? input?.baseUrl, root),
			...granted === void 0 ? {} : { granted },
			...toppedUp === void 0 ? {} : { toppedUp }
		}],
		windows: []
	};
}
function bucketWindows(buckets, fallbackReset) {
	if (!Array.isArray(buckets)) return void 0;
	const aggregate = (type) => {
		let total = 0;
		let remaining = 0;
		let count = 0;
		let singlePercent;
		let resetMs;
		for (const raw of buckets) {
			const entry = asRecord$5(raw);
			if (entry === void 0 || entry.type !== type) continue;
			const t = nonNegative(entry.total);
			const r = nonNegative(entry.remaining);
			if (t === void 0 || r === void 0) continue;
			count += 1;
			total += t;
			remaining += r;
			singlePercent = count === 1 ? stepPercent(entry.used_percent) : void 0;
			const candidateReset = positiveMs(entry.resets_at_ms) ?? positiveMs(entry.expires_at_ms);
			if (candidateReset !== void 0) resetMs = resetMs === void 0 ? candidateReset : Math.min(resetMs, candidateReset);
		}
		return count === 0 ? void 0 : {
			total,
			remaining,
			count,
			singlePercent,
			resetMs
		};
	};
	const primary = aggregate("subscription") ?? aggregate("topup");
	if (primary === void 0) return void 0;
	const usedPercent = primary.singlePercent ?? (primary.total > 0 ? clampPercent(Math.max(0, primary.total - primary.remaining) / primary.total * 100) : void 0);
	if (usedPercent === void 0) return void 0;
	const resetsAt = primary.resetMs !== void 0 ? normalizeResetAt(primary.resetMs) : fallbackReset !== void 0 ? normalizeResetAt(fallbackReset) : void 0;
	return {
		id: "credits",
		usedPercent,
		...resetsAt === void 0 ? {} : { resetsAt }
	};
}
function parseStepPlan(payload) {
	const root = asRecord$5(payload);
	if (root === void 0) throw new SourceError("parse", "Step Plan usage response is not a JSON object");
	if ((root.schema_version === void 0 ? 1 : toNumber$1(root.schema_version)) !== 1) throw new SourceError("parse", "Unsupported Step Plan schema_version");
	const plan = asRecord$5(root.plan);
	const quota = asRecord$5(root.quota);
	if (plan === void 0 || quota === void 0) throw new SourceError("parse", "Step Plan response is missing plan or quota");
	const subscriptionExpires = positiveMs(asRecord$5(plan.subscription)?.expires_at_ms);
	if (plan.family === "coding") {
		const rawWindows = Array.isArray(quota.windows) ? quota.windows : [];
		const found = /* @__PURE__ */ new Map();
		for (const [sourceId, id] of [["five_hour", "5h"], ["weekly", "7d"]]) {
			const entry = rawWindows.map(asRecord$5).find((item) => item?.id === sourceId && item.limited === true);
			if (entry === void 0) continue;
			const usedPercent = stepPercent(entry.used_percent);
			if (usedPercent === void 0) continue;
			const resetsAt = normalizeResetAt(entry.resets_at_ms);
			found.set(id, {
				id,
				usedPercent,
				...resetsAt === void 0 ? {} : { resetsAt }
			});
		}
		const windows = [...found.values()];
		if (windows.length === 0) throw new SourceError("parse", "Step Plan coding response has no usable quota window");
		return {
			balances: [],
			windows
		};
	}
	if (plan.family === "token") {
		const window = bucketWindows(quota.credit_buckets, subscriptionExpires);
		if (window === void 0) throw new SourceError("parse", "Step Plan token response has no usable credit buckets");
		return {
			balances: [],
			windows: [window]
		};
	}
	throw new SourceError("parse", "Step Plan account has no active plan");
}
const stepfun = {
	id: "stepfun",
	displayName: "StepFun",
	modes: ["api", "coding-plan"],
	credentialRefs: () => ["STEPFUN_API_KEY"],
	defaultBaseUrl: () => CN_BASE_URL$1,
	request(input) {
		return requestFor(baseOf(input.baseUrl), input.mode, input.apiKey);
	},
	fallbackRequests(input) {
		if (input.pinnedBaseUrl === true) return [];
		const primary = baseOf(input.baseUrl);
		if (primary !== CN_BASE_URL$1 && primary !== GLOBAL_BASE_URL$1) return [];
		return [requestFor(primary === GLOBAL_BASE_URL$1 ? CN_BASE_URL$1 : GLOBAL_BASE_URL$1, input.mode, input.apiKey)];
	},
	parse(payload, mode, input) {
		return mode === "coding-plan" ? parseStepPlan(payload) : parseAccounts(payload, input);
	}
};
// src/host/sources/mimo.ts
const PAYG_BASE_URL = "https://api.xiaomimimo.com";
const TOKEN_PLAN_BASE_URL = "https://token-plan-cn.xiaomimimo.com";
const BALANCE_PATH$1 = "/v1/platform/balance";
const TOKEN_PLAN_PATH = "/v1/platform/token_plan";
function asRecord$4(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function toNumber(value) {
	if (typeof value === "number") return Number.isFinite(value) ? value : void 0;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : void 0;
	}
}
/** Prefer a funded CNY entry, then any funded entry, so unstable array order never flips the display. */
function pickBalance(infos) {
	if (!Array.isArray(infos)) return void 0;
	const entries = [];
	for (const raw of infos) {
		const info = asRecord$4(raw);
		if (info === void 0) continue;
		const total = toNumber(info.total_available);
		const frozen = toNumber(info.frozen_balance) ?? 0;
		if (total === void 0) continue;
		entries.push({
			amount: total - frozen,
			currency: typeof info.currency === "string" && info.currency.trim() !== "" ? info.currency.trim().toUpperCase() : "CNY"
		});
	}
	if (entries.length === 0) return void 0;
	const cny = (list) => list.find((entry) => entry.currency === "CNY");
	const funded = entries.filter((entry) => entry.amount > 0);
	return cny(funded) ?? funded[0] ?? cny(entries) ?? entries[0];
}
/**
* `period.end_at` on the Token Plan endpoint is UTC formatted `YYYY-MM-DD HH:mm:ss`
* without a timezone marker — appending `Z` prevents `Date.parse` treating it as
* browser-local time.
*/
function parsePeriodEnd(value) {
	if (typeof value === "string") {
		const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?$/.exec(value.trim());
		if (match !== null) {
			const parsed = Date.parse(`${match[1]}T${match[2]}Z`);
			if (Number.isFinite(parsed)) return parsed;
		}
	}
	return normalizeResetAt(value);
}
function parseTokenPlan(payload) {
	const root = asRecord$4(payload);
	if (root === void 0) throw new SourceError("parse", "MiMo Token Plan response is not a JSON object");
	const quota = asRecord$4(root.quota);
	if (quota === void 0) throw new SourceError("parse", "MiMo Token Plan response is missing quota");
	const total = toNumber(quota.total_credits);
	if (total === void 0 || total <= 0) throw new SourceError("parse", "MiMo Token Plan quota total must be positive");
	const directUsed = toNumber(quota.used_credits);
	const remaining = toNumber(quota.remaining_credits);
	const used = directUsed ?? (remaining === void 0 ? void 0 : total - remaining);
	if (used === void 0) throw new SourceError("parse", "MiMo Token Plan response is missing used or remaining credits");
	const resetsAt = parsePeriodEnd(asRecord$4(root.period)?.end_at);
	return {
		balances: [],
		windows: [{
			id: "credits",
			usedPercent: clampPercent(used / total * 100),
			...resetsAt === void 0 ? {} : { resetsAt }
		}]
	};
}
/** Xiaomi MiMo balances and Token Plan quota on fixed official hosts. */
const mimo = {
	id: "mimo",
	displayName: "Xiaomi MiMo",
	modes: ["api", "coding-plan"],
	fixedBaseUrl: true,
	credentialRefs: (mode) => mode === "coding-plan" ? ["MIMO_TOKEN_PLAN_API_KEY"] : ["MIMO_API_KEY", "XIAOMI_MIMO_API_KEY"],
	defaultBaseUrl: (mode) => mode === "coding-plan" ? TOKEN_PLAN_BASE_URL : PAYG_BASE_URL,
	request(input) {
		return {
			url: `${input.mode === "coding-plan" ? TOKEN_PLAN_BASE_URL : PAYG_BASE_URL}${input.mode === "coding-plan" ? TOKEN_PLAN_PATH : BALANCE_PATH$1}`,
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				accept: "application/json"
			}
		};
	},
	parse(payload, mode) {
		if (mode === "coding-plan") return parseTokenPlan(payload);
		const root = asRecord$4(payload);
		if (root === void 0) throw new SourceError("parse", "MiMo balance response is not a JSON object");
		const picked = pickBalance(root.balance_infos);
		if (picked === void 0) throw new SourceError("parse", "MiMo balance response contains no usable balance_infos");
		return {
			balances: [picked],
			windows: []
		};
	}
};
// src/host/sources/sub2api.ts
const USAGE_PATH = "/v1/usage";
const DEFAULT_CURRENCY = "USD";
const WINDOW_RANK$1 = {
	"5h": 0,
	"1d": 1,
	"7d": 2,
	"30d": 3
};
/** Subscription window name -> our canonical id. */
const SUBSCRIPTION_WINDOWS = [
	{
		prefix: "daily",
		id: "1d"
	},
	{
		prefix: "weekly",
		id: "7d"
	},
	{
		prefix: "monthly",
		id: "30d"
	}
];
function asRecord$3(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function currencyOf(value) {
	if (typeof value !== "string") return DEFAULT_CURRENCY;
	const trimmed = value.trim().toUpperCase();
	return trimmed === "" ? DEFAULT_CURRENCY : trimmed;
}
/** `window: "5h" | "1d" | "7d"` as sent by Sub2API; unknown names are kept as-is. */
function rateWindowId(raw) {
	if (typeof raw !== "string") return void 0;
	const key = raw.trim().toLowerCase();
	if (key === "") return void 0;
	if (key === "5h") return "5h";
	if (key === "1d" || key === "24h") return "1d";
	if (key === "7d" || key === "168h") return "7d";
	if (key === "30d" || key === "1mo") return "30d";
	return /^[a-z0-9.]+$/.test(key) ? key : void 0;
}
function sortWindows$1(windows) {
	return [...windows].sort((a, b) => (WINDOW_RANK$1[a.id] ?? 99) - (WINDOW_RANK$1[b.id] ?? 99));
}
function percentFromPair(used, limit) {
	const cap = toFiniteNumber(limit);
	const spent = toFiniteNumber(used);
	if (cap === void 0 || cap <= 0 || spent === void 0) return null;
	return clampPercent(spent / cap * 100);
}
/**
* Sub2API is a self-hosted gateway that redistributes subscription quota as its own
* `sk-` keys. `GET /v1/usage` is the only endpoint an API key can read, it is
* undocumented and its field names have drifted between frontend and backend, so
* every field here is optional and unknown shapes degrade instead of throwing.
*/
const sub2api = {
	id: "sub2api",
	displayName: "Sub2API",
	modes: ["api", "coding-plan"],
	requiresBaseUrl: true,
	credentialRefs: () => ["SUB2API_API_KEY"],
	/** Self-hosted: there is no sensible default endpoint. */
	defaultBaseUrl: () => void 0,
	request(input) {
		const base = normalizeBaseUrl(input.baseUrl);
		if (base === void 0) throw new SourceError("config", "Sub2API requires the base URL of your own instance");
		return {
			url: `${base}${USAGE_PATH}`,
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				accept: "application/json"
			}
		};
	},
	parse(payload, _mode) {
		const root = asRecord$3(payload);
		if (root === void 0) throw new SourceError("parse", "Sub2API usage response is not a JSON object");
		const balances = [];
		const windows = /* @__PURE__ */ new Map();
		const quota = asRecord$3(root.quota);
		const quotaRemaining = quota === void 0 ? void 0 : toFiniteNumber(quota.remaining);
		const quotaLimit = quota === void 0 ? void 0 : toFiniteNumber(quota.limit);
		if (quotaRemaining !== void 0 && quotaRemaining >= 0 && quotaLimit !== void 0 && quotaLimit > 0) balances.push({
			amount: quotaRemaining,
			currency: currencyOf(quota?.unit ?? root.unit)
		});
		else {
			const wallet = toFiniteNumber(root.balance);
			if (wallet !== void 0 && wallet >= 0) balances.push({
				amount: wallet,
				currency: currencyOf(root.unit)
			});
		}
		const rateLimits = Array.isArray(root.rate_limits) ? root.rate_limits : [];
		for (const raw of rateLimits) {
			const entry = asRecord$3(raw);
			if (entry === void 0) continue;
			const id = rateWindowId(entry.window);
			if (id === void 0 || windows.has(id)) continue;
			const usedPercent = percentFromPair(entry.used, entry.limit);
			if (usedPercent === null) continue;
			const resetsAt = normalizeResetAt(entry.reset_at ?? entry.resetAt);
			windows.set(id, resetsAt === void 0 ? {
				id,
				usedPercent
			} : {
				id,
				usedPercent,
				resetsAt
			});
		}
		const subscription = asRecord$3(root.subscription);
		if (subscription !== void 0) for (const { prefix, id } of SUBSCRIPTION_WINDOWS) {
			if (windows.has(id)) continue;
			const usedPercent = percentFromPair(subscription[`${prefix}_usage_usd`], subscription[`${prefix}_limit_usd`]);
			if (usedPercent === null) continue;
			windows.set(id, {
				id,
				usedPercent
			});
		}
		const sorted = sortWindows$1(windows.values());
		if (balances.length === 0 && sorted.length === 0) throw new SourceError("parse", "Sub2API usage response carries neither balance nor quota window");
		return {
			balances,
			windows: sorted
		};
	}
};
// src/host/sources/volcengine.ts
/**
* Volcengine (火山引擎) account balance and Ark plan quota windows.
*
* Authentication uses a signed **Access Key / Secret Key pair** (console IAM keys),
* never the Ark inference key (`VOLCES_API_KEY`), for both modes:
*
* - `api` (balance): signed GET on the Billing OpenAPI
*     `https://billing.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01`
*   (`Result.{AvailableBalance, CashBalance, ...}`; signing omits `content-type` as
*   a GET has no body).
* - `coding-plan` (Coding Plan or Agent Plan quota windows): signed POST on the
*   control-plane OpenAPI gateway `https://open.volcengineapi.com` (never a relay
*   or model endpoint), service `ark`, body `'{}'`, `content-type: application/json`:
*     - `variant: 'coding'` (default) → `Action=GetCodingPlanUsage`, reading
*       `Result.QuotaUsage[]` (`Level` session/weekly/monthly, `Percent` is **used**
*       percent 0..100, `ResetTimestamp` is Unix **seconds**).
*     - `variant: 'agent'` → `Action=GetAFPUsage`, reading `Result` buckets
*       `AFPFiveHour` / `AFPWeekly` / `AFPMonthly` (`AFPDaily` is not an Ark console
*       window and is skipped). Both `{Quota, Used, ResetTime(ms)}` and
*       `{Percent, ResetTimestamp}` / `{Used, Total}` shapes are accepted.
*
* V4 signing rules verified against `volc-sdk-golang` (`base.GetSignRequest`)
* known-answer vectors (see tests/sources/volcengine.test.ts):
*   - canonical headers & SignedHeaders sorted: `content-type;host;x-content-sha256;x-date`
*   - algorithm `HMAC-SHA256` (no AWS4 prefix), scope ending `/request`, SK used bare
*   - canonical query sorted by key and RFC 3986 percent-encoded; query and URL match
*/
const HOST = "billing.volcengineapi.com";
const SERVICE = "billing";
const REGION = "cn-north-1";
const VERSION = "2022-01-01";
const ACTION = "QueryBalanceAcct";
const SIGNED_HEADERS = "host;x-content-sha256;x-date";
const PLAN_HOST = "open.volcengineapi.com";
const PLAN_SERVICE = "ark";
const PLAN_VERSION = "2024-01-01";
/** Ark Coding Plan and Agent Plan control-plane default region. */
const PLAN_REGION = "cn-beijing";
const PLAN_CONTENT_TYPE = "application/json";
const PLAN_BODY = "{}";
const PLAN_SIGNED_HEADERS = "content-type;host;x-content-sha256;x-date";
const PLAN_WINDOW_RANK = {
	"5h": 0,
	"7d": 1,
	"30d": 2
};
function hmacSha256(key, data) {
	return createHmac("sha256", key).update(data, "utf8").digest();
}
function sha256Hex(data) {
	return createHash("sha256").update(data, "utf8").digest("hex");
}
/** RFC 3986 unreserved-only percent encoding over UTF-8 bytes. Exported for direct vector tests. */
function uriEncode(input) {
	let out = "";
	for (const byte of Buffer.from(input, "utf8")) out += byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 || byte >= 48 && byte <= 57 || byte === 45 || byte === 95 || byte === 46 || byte === 126 ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
	return out;
}
/** `2026-11-20T13:31:54.000Z` -> `20261120T133154Z` */
function xDateOf(now) {
	return `${new Date(now).toISOString().replace(/[:-]/g, "").slice(0, 15)}Z`;
}
function canonicalQuery(params) {
	return [...params].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${uriEncode(key)}=${uriEncode(value)}`).join("&");
}
/**
* Build the signed GET for `QueryBalanceAcct`.
*
* `now` is injected rather than read from the clock so tests pin the signature
* output; the request would otherwise differ on every run.
*/
function signBalanceRequest(accessKey, secretKey, now) {
	const xDate = xDateOf(now);
	const shortDate = xDate.slice(0, 8);
	const payloadHash = sha256Hex("");
	const query = canonicalQuery([["Action", ACTION], ["Version", VERSION]]);
	const canonicalRequest = [
		"GET",
		"/",
		query,
		`host:${HOST}\nx-content-sha256:${payloadHash}\nx-date:${xDate}\n`,
		SIGNED_HEADERS,
		payloadHash
	].join("\n");
	const credentialScope = `${shortDate}/${REGION}/${SERVICE}/request`;
	const stringToSign = [
		"HMAC-SHA256",
		xDate,
		credentialScope,
		sha256Hex(canonicalRequest)
	].join("\n");
	const signature = hmacSha256(hmacSha256(hmacSha256(hmacSha256(hmacSha256(Buffer.from(secretKey, "utf8"), shortDate), REGION), SERVICE), "request"), stringToSign).toString("hex");
	return {
		query,
		headers: {
			host: HOST,
			"x-date": xDate,
			"x-content-sha256": payloadHash,
			authorization: `HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${SIGNED_HEADERS}, Signature=${signature}`
		}
	};
}
/**
* Build the signed POST for Ark plan quota (`GetCodingPlanUsage` or `GetAFPUsage`)
* on the fixed control-plane host `open.volcengineapi.com`.
*/
function signPlanRequest(accessKey, secretKey, region, action, now) {
	const xDate = xDateOf(now);
	const shortDate = xDate.slice(0, 8);
	const payloadHash = sha256Hex(PLAN_BODY);
	const query = canonicalQuery([["Action", action], ["Version", PLAN_VERSION]]);
	const canonicalRequest = [
		"POST",
		"/",
		query,
		`content-type:${PLAN_CONTENT_TYPE}\nhost:${PLAN_HOST}\nx-content-sha256:${payloadHash}\nx-date:${xDate}\n`,
		PLAN_SIGNED_HEADERS,
		payloadHash
	].join("\n");
	const credentialScope = `${shortDate}/${region}/${PLAN_SERVICE}/request`;
	const stringToSign = [
		"HMAC-SHA256",
		xDate,
		credentialScope,
		sha256Hex(canonicalRequest)
	].join("\n");
	const signature = hmacSha256(hmacSha256(hmacSha256(hmacSha256(hmacSha256(Buffer.from(secretKey, "utf8"), shortDate), region), PLAN_SERVICE), "request"), stringToSign).toString("hex");
	return {
		url: `https://${PLAN_HOST}/?${query}`,
		body: PLAN_BODY,
		headers: {
			host: PLAN_HOST,
			"content-type": PLAN_CONTENT_TYPE,
			"x-date": xDate,
			"x-content-sha256": payloadHash,
			accept: "application/json",
			authorization: `HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${PLAN_SIGNED_HEADERS}, Signature=${signature}`
		}
	};
}
function asRecord$2(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** Error codes that mean "this AK/SK pair is wrong", not "the endpoint failed". */
const AUTH_CODES = /auth|signature|accessdenied|forbidden|credential|accesskey|unauthorized|denied/i;
/** Throws on a Volcengine OpenAPI error envelope without ever echoing server `Message`. */
function throwOnEnvelopeError(root, includeTopLevelError) {
	const envelope = asRecord$2(asRecord$2(root.ResponseMetadata)?.Error) ?? (includeTopLevelError ? asRecord$2(root.Error) : void 0);
	if (envelope === void 0) return;
	const rawCode = envelope.Code;
	if (typeof rawCode === "string" && rawCode.trim() !== "") {
		const code = /^[A-Za-z0-9._-]{1,64}$/.test(rawCode.trim()) ? rawCode.trim() : "Error";
		throw new SourceError(AUTH_CODES.test(code) ? "auth" : "http", `volcengine ${code}`);
	}
}
function parseBalance$1(payload) {
	const root = asRecord$2(payload);
	if (root === void 0) throw new SourceError("parse", "volcengine balance response is not a JSON object");
	throwOnEnvelopeError(root, false);
	const result = asRecord$2(root.Result) ?? root;
	const available = toFiniteNumber(result.AvailableBalance);
	const cash = toFiniteNumber(result.CashBalance);
	const amount = available ?? cash;
	if (amount === void 0) throw new SourceError("parse", "volcengine balance response contains no Result.AvailableBalance");
	const balance = {
		amount,
		currency: typeof result.Currency === "string" && result.Currency.trim() !== "" ? result.Currency.trim() : "CNY"
	};
	if (cash !== void 0 && cash !== amount) balance.toppedUp = cash;
	return {
		balances: [balance],
		windows: []
	};
}
function sortedWindows(found) {
	return [...found.values()].sort((a, b) => (PLAN_WINDOW_RANK[a.id] ?? 99) - (PLAN_WINDOW_RANK[b.id] ?? 99));
}
/** Coding Plan `Level` names -> our canonical window ids (`daily` and unknown levels are skipped). */
function codingLevelId(level) {
	if (typeof level !== "string") return void 0;
	const key = level.trim().toLowerCase();
	if (key === "session" || key === "5h") return "5h";
	if (key === "weekly") return "7d";
	if (key === "monthly" || key === "month") return "30d";
}
function parseCodingPlanWindows(result) {
	const items = Array.isArray(result.QuotaUsage) ? result.QuotaUsage : [];
	const found = /* @__PURE__ */ new Map();
	for (const raw of items) {
		const item = asRecord$2(raw);
		if (item === void 0) continue;
		const id = codingLevelId(item.Level);
		if (id === void 0 || found.has(id)) continue;
		const percent = toFiniteNumber(item.Percent);
		if (percent === void 0 || percent < 0) continue;
		const resetsAt = normalizeResetAt(item.ResetTimestamp);
		found.set(id, {
			id,
			usedPercent: clampPercent(percent),
			...resetsAt === void 0 ? {} : { resetsAt }
		});
	}
	return sortedWindows(found);
}
function parseAgentBucket(value) {
	const bucket = asRecord$2(value);
	if (bucket === void 0) return void 0;
	const limit = toFiniteNumber(bucket.Quota ?? bucket.Total);
	if (limit !== void 0 && limit <= 0) return void 0;
	let usedPercent;
	const percent = toFiniteNumber(bucket.Percent);
	if (percent !== void 0 && percent >= 0) usedPercent = clampPercent(percent);
	else {
		const used = toFiniteNumber(bucket.Used);
		if (used === void 0 || used < 0 || limit === void 0) return void 0;
		usedPercent = clampPercent(used / limit * 100);
	}
	const resetsAt = normalizeResetAt(bucket.ResetTime) ?? normalizeResetAt(bucket.ResetTimestamp);
	return {
		usedPercent,
		...resetsAt === void 0 ? {} : { resetsAt }
	};
}
function parseAgentPlanWindows(result) {
	const found = /* @__PURE__ */ new Map();
	for (const [field, id] of [
		["AFPFiveHour", "5h"],
		["AFPWeekly", "7d"],
		["AFPMonthly", "30d"]
	]) {
		const window = parseAgentBucket(result[field]);
		if (window !== void 0) found.set(id, {
			id,
			...window
		});
	}
	return sortedWindows(found);
}
const volcengine = {
	id: "volcengine",
	displayName: "Volcengine 火山引擎",
	modes: ["api", "coding-plan"],
	/** The Access Key is the primary half; the Secret Key arrives via `secretRefs` in both modes. */
	credentialRefs: () => ["VOLC_ACCESS_KEY"],
	secretRefs: () => ["VOLC_SECRET_KEY"],
	defaultBaseUrl: (mode) => mode === "coding-plan" ? `https://${PLAN_HOST}` : `https://${HOST}`,
	/** Signing is bound to fixed official endpoints; provider/model baseUrl is never a request target. */
	fixedBaseUrl: true,
	request(input) {
		const accessKey = input.apiKey.trim();
		const secretKey = (input.secret ?? "").trim();
		if (accessKey === "" || secretKey === "") throw new SourceError("config", "volcengine needs an Access Key and Secret Key pair (VOLC_ACCESS_KEY / VOLC_SECRET_KEY)");
		if (input.mode === "coding-plan") {
			const action = input.variant === "agent" ? "GetAFPUsage" : "GetCodingPlanUsage";
			const signed = signPlanRequest(accessKey, secretKey, PLAN_REGION, action, input.now ?? Date.now());
			return {
				url: signed.url,
				method: "POST",
				body: signed.body,
				headers: signed.headers,
				redirect: "error"
			};
		}
		const signed = signBalanceRequest(accessKey, secretKey, input.now ?? Date.now());
		return {
			url: `https://${HOST}/?${signed.query}`,
			headers: signed.headers,
			redirect: "error"
		};
	},
	parse(payload, mode, input) {
		if (mode !== "coding-plan") return parseBalance$1(payload);
		const root = asRecord$2(payload);
		if (root === void 0) throw new SourceError("parse", "volcengine plan response is not a JSON object");
		throwOnEnvelopeError(root, true);
		const result = asRecord$2(root.Result) ?? root;
		const windows = input?.variant === "agent" ? parseAgentPlanWindows(result) : parseCodingPlanWindows(result);
		if (windows.length === 0) throw new SourceError("parse", input?.variant === "agent" ? "volcengine Agent Plan response has no usable quota windows (account may not subscribe)" : "volcengine Coding Plan response has no usable quota windows (account may not subscribe)");
		return {
			balances: [],
			windows
		};
	}
};
// src/host/sources/zai.ts
/**
* GLM coding plans are regional and the key only works on its own region's host:
* a China key answers `身份验证失败` on the global host and vice versa, with HTTP
* 200 rather than a redirect. China is the primary because that is where the
* coding plan is sold; the global host is the mirror.
*/
const CN_BASE_URL = "https://open.bigmodel.cn";
const GLOBAL_BASE_URL = "https://api.z.ai";
const QUOTA_PATH = "/api/monitor/usage/quota/limit";
const BALANCE_PATH = "/api/biz/account/query-customer-account-report";
/** Display order for the windows we know; anything else keeps its insertion order after these. */
const WINDOW_RANK = {
	"5h": 0,
	"1d": 1,
	"7d": 2
};
/** Provider window names -> our canonical ids. Unknown names are kept verbatim. */
function canonicalWindowId(raw) {
	const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
	if (/^(five_?hour|fivehour|rolling|5h)$/.test(key)) return "5h";
	if (/^(weekly|week|seven_?day|sevenday|7d)$/.test(key)) return "7d";
	if (/^(daily|day|1d)$/.test(key)) return "1d";
	if (/^month(ly)?$/.test(key)) return "30d";
	return key;
}
function asRecord$1(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** Percentage of one `limits[]` entry: explicit `percentage` first, else currentValue/usage. */
function percentOfLimit(limit) {
	const explicit = toFiniteNumber(limit.percentage);
	if (explicit !== void 0) return clampPercent(explicit);
	const usage = toFiniteNumber(limit.usage);
	const current = toFiniteNumber(limit.currentValue);
	if (usage !== void 0 && usage > 0 && current !== void 0) return clampPercent(current / usage * 100);
	return null;
}
/** The 2026-08 monitor endpoint: `data.limits[]`, mapped by unit (3 = hours, 6 = weeks). */
function parseLimits(data) {
	const body = asRecord$1(data.data);
	const limits = body === void 0 ? void 0 : body.limits;
	if (!Array.isArray(limits)) return void 0;
	const found = /* @__PURE__ */ new Map();
	const unassigned = [];
	for (const raw of limits) {
		const limit = asRecord$1(raw);
		if (limit === void 0) continue;
		if (limit.type !== "TOKENS_LIMIT" && limit.type !== "CREDIT_LIMIT") continue;
		const usedPercent = percentOfLimit(limit);
		if (usedPercent === null) continue;
		const resetsAt = normalizeResetAt(limit.nextResetTime);
		const window = resetsAt === void 0 ? {
			id: "",
			usedPercent
		} : {
			id: "",
			usedPercent,
			resetsAt
		};
		const unit = toFiniteNumber(limit.unit);
		if (unit === 3) {
			if (!found.has("5h")) found.set("5h", {
				...window,
				id: "5h"
			});
		} else if (unit === 6) {
			if (!found.has("7d")) found.set("7d", {
				...window,
				id: "7d"
			});
		} else if (unit === void 0) unassigned.push({
			usedPercent,
			...resetsAt === void 0 ? {} : { resetsAt },
			resetMs: resetsAt ?? 0
		});
	}
	unassigned.sort((a, b) => a.resetMs - b.resetMs);
	for (const item of unassigned) {
		const id = found.has("5h") ? found.has("7d") ? void 0 : "7d" : "5h";
		if (id === void 0) break;
		found.set(id, {
			id,
			usedPercent: item.usedPercent,
			...item.resetsAt === void 0 ? {} : { resetsAt: item.resetsAt }
		});
	}
	return found.size > 0 ? sortWindows(found.values()) : void 0;
}
/** The legacy billing endpoint: `plans[]`, where the reset span decides 5h vs weekly. */
function parsePlans(data) {
	if (!Array.isArray(data.plans)) return void 0;
	const found = /* @__PURE__ */ new Map();
	for (const raw of data.plans) {
		const plan = asRecord$1(raw);
		if (plan === void 0) continue;
		const total = toFiniteNumber(plan.total_units);
		const used = toFiniteNumber(plan.used_units);
		const usedPercent = total !== void 0 && total > 0 && used !== void 0 ? clampPercent(used / total * 100) : normalizePercent(plan.utilization ?? plan.percent ?? plan.used_percentage);
		if (usedPercent === null) continue;
		const resetsAt = normalizeResetAt(plan.period_end);
		const spanMs = resetsAt === void 0 ? NaN : resetsAt - Date.now();
		const id = Number.isFinite(spanMs) && spanMs > 864e5 ? "7d" : "5h";
		found.set(id, resetsAt === void 0 ? {
			id,
			usedPercent
		} : {
			id,
			usedPercent,
			resetsAt
		});
	}
	return found.size > 0 ? sortWindows(found.values()) : void 0;
}
/** A flat `{ five_hour: { utilization, resets_at }, ... }` object (Anthropic-like). */
function parseFlatWindows(data) {
	const found = /* @__PURE__ */ new Map();
	for (const [name, raw] of Object.entries(data)) {
		if (name === "plans" || name === "data") continue;
		const entry = asRecord$1(raw);
		if (entry === void 0) continue;
		const usedPercent = normalizePercent(entry.utilization ?? entry.percent ?? entry.used_percentage);
		if (usedPercent === null) continue;
		const id = canonicalWindowId(name);
		if (found.has(id)) continue;
		const resetsAt = normalizeResetAt(entry.resets_at ?? entry.reset_at ?? entry.resetsAt);
		found.set(id, resetsAt === void 0 ? {
			id,
			usedPercent
		} : {
			id,
			usedPercent,
			resetsAt
		});
	}
	return found.size > 0 ? sortWindows(found.values()) : void 0;
}
/** Recognise the error envelopes these endpoints return with HTTP 200. */
function errorEnvelope(root) {
	const nested = asRecord$1(root.error);
	const rawCode = toFiniteNumber(root.code) ?? toFiniteNumber(nested?.code);
	const rawMessage = typeof root.msg === "string" && root.msg || typeof root.message === "string" && root.message || typeof nested?.message === "string" && nested.message || "";
	if (!(root.success === false || nested !== void 0)) return void 0;
	const trimmed = rawMessage.trim();
	const message = (trimmed === "" ? `error ${rawCode ?? "unknown"}` : trimmed).slice(0, 200);
	return {
		kind: rawCode === 1e3 ? "auth" : "http",
		message
	};
}
function sortWindows(windows) {
	return [...windows].sort((a, b) => (WINDOW_RANK[a.id] ?? 99) - (WINDOW_RANK[b.id] ?? 99));
}
/**
* z.ai / Zhipu GLM coding plan. The monitor endpoint is the only documented-free
* source of the rolling 5h and weekly windows; the legacy and flat shapes are kept
* as fallbacks because the endpoint is community-reverse-engineered and has already
* changed shape once.
*/
function quotaRequest(base, apiKey) {
	return {
		url: `${base}${QUOTA_PATH}`,
		headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		}
	};
}
function balanceOrigin(baseUrl) {
	if (baseUrl !== void 0) try {
		const url = new URL(baseUrl);
		if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
	} catch {}
	return CN_BASE_URL;
}
/** Mirrors are only tried on official regional hosts or when no base URL is set (never on custom relays). */
function allowsOfficialMirror(baseUrl) {
	if (baseUrl === void 0 || baseUrl.trim() === "") return true;
	try {
		const origin = new URL(baseUrl).origin;
		return origin === CN_BASE_URL || origin === GLOBAL_BASE_URL;
	} catch {
		return false;
	}
}
function balanceRequest(base, apiKey) {
	return {
		url: `${base}${BALANCE_PATH}`,
		headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		}
	};
}
function parseBalance(payload, input) {
	const root = asRecord$1(payload);
	if (root === void 0) throw new SourceError("parse", "z.ai balance response is not a JSON object");
	const failure = errorEnvelope(root);
	if (failure !== void 0) throw new SourceError(failure.kind, failure.message);
	const data = asRecord$1(root.data) ?? root;
	const amount = toFiniteNumber(data.availableBalance) ?? toFiniteNumber(data.balance);
	if (amount === void 0) throw new SourceError("parse", "z.ai balance response carries no usable balance");
	const origin = (input?.requestUrl ?? input?.baseUrl) !== void 0 ? balanceOrigin(input?.requestUrl ?? input?.baseUrl) : CN_BASE_URL;
	const host = new URL(origin).hostname;
	return {
		balances: [{
			amount,
			currency: typeof data.currency === "string" && data.currency.trim() !== "" ? data.currency.trim().toUpperCase() : host.endsWith("bigmodel.cn") ? "CNY" : "USD"
		}],
		windows: []
	};
}
// src/host/sources/index.ts
/** Every data source shipped in v1, in the order the settings page lists them. */
const ALL_SOURCES = [
	deepseek,
	{
		id: "zai",
		displayName: "z.ai / GLM",
		modes: ["coding-plan", "api"],
		credentialRefs: () => [
			"ZAI_API_KEY",
			"GLM_API_KEY",
			"ZHIPU_API_KEY"
		],
		defaultBaseUrl: () => CN_BASE_URL,
		request(input) {
			if (input.mode === "api") return balanceRequest(balanceOrigin(input.baseUrl), input.apiKey);
			return quotaRequest(normalizeBaseUrl(input.baseUrl) ?? CN_BASE_URL, input.apiKey);
		},
		/**
		* Try the other region unless the user pinned an endpoint themselves: a declared
		* host is a strong hint, but a wrong region guess is exactly what the mirror is
		* there to survive.
		*/
		fallbackRequests(input) {
			if (input.pinnedBaseUrl === true || !allowsOfficialMirror(input.baseUrl)) return [];
			if (input.mode === "api") return [balanceRequest(balanceOrigin(input.baseUrl) === GLOBAL_BASE_URL ? CN_BASE_URL : GLOBAL_BASE_URL, input.apiKey)];
			return [quotaRequest((normalizeBaseUrl(input.baseUrl) ?? CN_BASE_URL) === GLOBAL_BASE_URL ? CN_BASE_URL : GLOBAL_BASE_URL, input.apiKey)];
		},
		parse(payload, mode, input) {
			if (mode === "api") return parseBalance(payload, input);
			const root = asRecord$1(payload);
			if (root === void 0) throw new SourceError("parse", "z.ai quota response is not a JSON object");
			const failure = errorEnvelope(root);
			if (failure !== void 0) throw new SourceError(failure.kind, failure.message);
			const windows = parseLimits(root) ?? parsePlans(root) ?? parseFlatWindows(root);
			if (windows === void 0 || windows.length === 0) throw new SourceError("parse", "z.ai quota response contains no usable 5h/7d window");
			return {
				balances: [],
				windows
			};
		}
	},
	kimi,
	opencode,
	sub2api,
	newapi,
	openai,
	volcengine,
	openrouter,
	siliconflow,
	minimax,
	stepfun,
	mimo
];
function findSource(id) {
	return ALL_SOURCES.find((source) => source.id === id);
}
// src/shared/display.ts
const OPENAI_BILLING_URL = "https://platform.openai.com/settings/organization/billing/overview";
// src/host/catalog.ts
/** Flatten the adapters into plain JSON, because this crosses the RPC boundary. */
function toSourceCatalog(sources = ALL_SOURCES) {
	const catalog = sources.map((source) => {
		const defaultBaseUrl = {};
		const credentialRefs = {};
		const secretCredentialRefs = {};
		const officialOrigins = {};
		for (const mode of source.modes) {
			const base = source.defaultBaseUrl(mode);
			if (base !== void 0) defaultBaseUrl[mode] = base;
			const origins = [
				originOf$3(base),
				...(source.officialOrigins?.[mode] ?? []).map(originOf$3),
				...(source.fallbackRequests?.({
					mode,
					apiKey: ""
				}) ?? []).map((request) => originOf$3(request.url))
			].filter((value) => value !== void 0);
			officialOrigins[mode] = [...new Set(origins)];
			credentialRefs[mode] = [...source.credentialRefs(mode)];
			const secretRefs = source.secretRefs?.(mode);
			if (secretRefs !== void 0 && secretRefs.length > 0) secretCredentialRefs[mode] = [...secretRefs];
		}
		const entry = {
			id: source.id,
			displayName: source.displayName,
			modes: [...source.modes],
			requiresBaseUrl: source.requiresBaseUrl === true,
			defaultBaseUrl,
			credentialRefs,
			officialOrigins
		};
		if (source.fixedBaseUrl === true) entry.fixedBaseUrl = true;
		if (source.adminEditableBaseUrl === true) entry.adminEditableBaseUrl = true;
		if (source.adminOfficialOrigins !== void 0) entry.adminOfficialOrigins = [...source.adminOfficialOrigins];
		if (source.adminOriginMap !== void 0) entry.adminOriginMap = { ...source.adminOriginMap };
		if (source.adminRequiresUserId === true) entry.adminRequiresUserId = true;
		if (Object.keys(secretCredentialRefs).length > 0) entry.secretCredentialRefs = secretCredentialRefs;
		if (source.id === "openai") entry.unavailable = {
			reason: "openai-public-api",
			billingUrl: OPENAI_BILLING_URL
		};
		return entry;
	});
	if (!catalog.some((entry) => entry.id === "openai")) catalog.push({
		id: "openai",
		displayName: "OpenAI",
		modes: [],
		requiresBaseUrl: false,
		defaultBaseUrl: {},
		credentialRefs: {},
		unavailable: {
			reason: "openai-public-api",
			billingUrl: OPENAI_BILLING_URL
		}
	});
	return catalog;
}
// src/host/credential-fallback.ts
function withCredentialFallback(platform, deps = {}) {
	const environment = deps.environment ?? process.env;
	const fromEnvironment = (ref) => {
		const value = environment[ref];
		if (typeof value !== "string") return void 0;
		const trimmed = value.trim();
		return trimmed === "" ? void 0 : {
			value: trimmed,
			source: "env (direct)"
		};
	};
	return {
		resolve: async (ref) => {
			try {
				return await platform.resolve(ref);
			} catch {
				return fromEnvironment(ref);
			}
		},
		describe: async (ref) => {
			try {
				return await platform.describe(ref);
			} catch {
				const fallback = fromEnvironment(ref);
				if (fallback === void 0) return {
					configured: false,
					writable: false
				};
				return {
					configured: true,
					source: fallback.source,
					writable: false
				};
			}
		}
	};
}
// src/host/credentials.ts
function clean(ref) {
	if (ref === void 0) return void 0;
	const trimmed = ref.trim();
	return trimmed === "" ? void 0 : trimmed;
}
/**
* The refs to probe for one source+mode, most specific first: the user's explicit
* override, then refs derived from the provider's own configuration, then the
* source's built-in candidates.
*/
function orderedCredentialRefs(source, mode, options = {}) {
	if (mode === "admin") {
		const ref = clean(options.overrideRef);
		return ref === void 0 ? [] : [ref];
	}
	const signed = (source.secretRefs?.(mode)?.length ?? 0) > 0;
	const ordered = [];
	for (const candidate of [
		clean(options.overrideRef),
		...signed ? [] : options.preferredRefs ?? [],
		...!signed && options.allowDefaultRefs === false ? [] : source.credentialRefs(mode)
	]) {
		const ref = clean(candidate);
		if (ref === void 0 || ordered.includes(ref)) continue;
		ordered.push(ref);
	}
	return ordered;
}
/** Ordered Secret Key refs for a signed pair: explicit override first, then the source's `secretRefs`. */
function orderedSecretRefs(source, mode, overrideRef) {
	const base = source.secretRefs?.(mode);
	if (base === void 0 || base.length === 0) return [];
	const ordered = [];
	for (const candidate of [clean(overrideRef), ...base]) {
		const ref = clean(candidate);
		if (ref === void 0 || ordered.includes(ref)) continue;
		ordered.push(ref);
	}
	return ordered;
}
/** The first candidate that resolves to a non-blank secret wins. */
async function resolveApiKey(source, mode, options, lookup) {
	for (const ref of orderedCredentialRefs(source, mode, options)) {
		const resolved = await lookup.resolve(ref);
		if (resolved === void 0 || resolved.value.trim() === "") continue;
		return {
			apiKey: resolved.value.trim(),
			ref,
			origin: resolved.source
		};
	}
}
/**
* The second half of a signed credential pair (Volcengine AK/SK), resolved from
* `overrideRef` (when given) then the source's `secretRefs`. Returns undefined
* for bearer-only sources, and also when the pair is incomplete: a signature
* cannot be built from one half, so a missing secret must fail as "not configured".
*/
async function resolveSecret(source, mode, lookup, overrideRef) {
	for (const ref of orderedSecretRefs(source, mode, overrideRef)) {
		const resolved = await lookup.resolve(ref);
		if (resolved === void 0 || resolved.value.trim() === "") continue;
		return {
			value: resolved.value.trim(),
			ref
		};
	}
}
/**
* Status of every candidate, for the settings page. Never returns a secret: only
* whether a ref is configured and which layer provides it. `configured` is true
* only when every half this source+mode requires is ready (both AK and SK for a
* signed pair).
*/
async function describeCredentials(source, mode, options, lookup) {
	const candidates = [];
	let resolvedRef;
	let resolvedSource;
	let resolvedWritable;
	for (const ref of orderedCredentialRefs(source, mode, options)) {
		const described = await lookup.describe(ref);
		const candidate = {
			ref,
			configured: described.configured,
			writable: described.writable
		};
		if (described.source !== void 0) candidate.source = described.source;
		candidates.push(candidate);
		if (described.configured && resolvedRef === void 0) {
			resolvedRef = ref;
			resolvedSource = described.source;
			resolvedWritable = described.writable;
		}
	}
	const secretPart = await describeSecret(source, mode, lookup, options.secretKeyRef);
	const secretMissing = secretPart.secretMissing === true;
	return {
		candidates,
		configured: resolvedRef !== void 0 && !secretMissing,
		...resolvedRef === void 0 ? {} : { ref: resolvedRef },
		...resolvedSource === void 0 ? {} : { source: resolvedSource },
		...resolvedWritable === void 0 ? {} : { writable: resolvedWritable },
		...secretPart
	};
}
/**
* Secret half of a signed pair, reported alongside the access key so the settings
* page never calls a half-configured source ready. Bearer-only sources contribute
* nothing here.
*/
async function describeSecret(source, mode, lookup, overrideRef) {
	const refs = orderedSecretRefs(source, mode, overrideRef);
	if (refs.length === 0) return {};
	const secretCandidates = [];
	let firstConfigured;
	for (const ref of refs) {
		const described = await lookup.describe(ref);
		const candidate = {
			ref,
			configured: described.configured,
			writable: described.writable
		};
		if (described.source !== void 0) candidate.source = described.source;
		secretCandidates.push(candidate);
		if (described.configured && firstConfigured === void 0) firstConfigured = candidate;
	}
	return {
		secretCandidates,
		...firstConfigured === void 0 ? {} : { secretRef: firstConfigured.ref },
		secretMissing: firstConfigured === void 0
	};
}
// src/host/provider-refs.ts
const CATALOG = toSourceCatalog();
const NATIVE_DEEPSEEK_IDS = ["deepseek", "deepseek-official"];
function asRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** Discover only the target owner's declared ref, never another provider's key. */
function providerCredentialRefs(input) {
	if (input.mode === "account" || input.mode === "admin" || input.provider === void 0) return [];
	const config = input.config ?? DEFAULT_CONFIG;
	const profile = asRecord(asRecord(asRecord(input.piAiSettings)?.providers)?.[input.provider]);
	let ref;
	if (profile !== void 0) {
		const baseUrl = typeof profile.baseURL === "string" ? profile.baseURL : void 0;
		const resolution = resolveProvider({
			provider: input.provider,
			endpointHint: baseUrl,
			config,
			catalog: CATALOG
		});
		if (resolution.sourceId !== input.sourceId || resolution.mode === null) return [];
		if (input.mode !== void 0 && resolution.mode !== input.mode) return [];
		if (input.baseUrl !== void 0) {
			const targetOrigin = originOf$3(input.baseUrl);
			const sourceEntry = CATALOG.find((entry) => entry.id === input.sourceId);
			const declaredOrigin = profile.baseURL === void 0 ? originOf$3(sourceEntry?.defaultBaseUrl[resolution.mode]) : originOf$3(baseUrl);
			if (targetOrigin === void 0 || declaredOrigin === void 0 || targetOrigin !== declaredOrigin) return [];
		}
		ref = profile.apiKeyEnv;
	} else if (input.sourceId === "deepseek" && NATIVE_DEEPSEEK_IDS.includes(input.provider)) {
		const settings = asRecord(input.deepseekSettings);
		const declaredOrigin = originOf$3(typeof settings?.baseURL === "string" && settings.baseURL.trim() !== "" ? settings.baseURL : "https://api.deepseek.com") ?? "https://api.deepseek.com";
		if (input.baseUrl !== void 0 && originOf$3(input.baseUrl) !== declaredOrigin) return [];
		ref = settings?.apiKeyEnv;
	}
	return typeof ref === "string" && ref.trim() !== "" ? [ref.trim()] : [];
}
/**
* Bind the owner ref before deduplication. The very same names determine target
* identity, credential lookup, and the browser's snapshot key.
*/
function providerKeyEnvs(piAiSettings, deepseekSettings, config = DEFAULT_CONFIG) {
	const providers = asRecord(asRecord(piAiSettings)?.providers);
	const result = {};
	const hints = providerEndpointHints(piAiSettings, deepseekSettings);
	const owners = /* @__PURE__ */ new Set([...Object.keys(providers ?? {}), ...NATIVE_DEEPSEEK_IDS]);
	for (const provider of owners) {
		if (provider === "__proto__" || provider === "constructor" || provider === "prototype") continue;
		const route = resolveProvider({
			provider,
			config,
			catalog: CATALOG,
			endpointHint: hints[provider]
		});
		if (route.mode === null || route.sourceId === null) continue;
		const source = CATALOG.find((entry) => entry.id === route.sourceId);
		if (source === void 0 || source.secretCredentialRefs?.[route.mode]?.length) continue;
		const baseUrl = source.fixedBaseUrl ? source.defaultBaseUrl[route.mode] : route.baseUrl ?? source.defaultBaseUrl[route.mode];
		const [ref] = providerCredentialRefs({
			provider,
			sourceId: route.sourceId,
			mode: route.mode,
			baseUrl,
			config,
			piAiSettings,
			deepseekSettings
		});
		if (ref !== void 0) result[provider] = ref;
	}
	return result;
}
/**
* The endpoint each configured DSH provider declares (`llm-pi-ai` profiles carry a
* `baseURL`). Its origin also supplies the account request endpoint, and a
* sanitized origin is shared with the browser for consistent resolution.
*/
function providerEndpointHints(piAiSettings, deepseekSettings) {
	const providers = asRecord(asRecord(piAiSettings)?.providers);
	const hints = {};
	if (providers !== void 0) for (const [providerId, raw] of Object.entries(providers)) {
		const profile = asRecord(raw);
		const baseUrl = profile === void 0 ? void 0 : profile.baseURL;
		if (typeof baseUrl !== "string") continue;
		const trimmed = baseUrl.trim();
		if (trimmed !== "") hints[providerId] = trimmed;
	}
	const dsSettings = asRecord(deepseekSettings);
	const dsBase = typeof dsSettings?.baseURL === "string" ? dsSettings.baseURL.trim() : "";
	if (dsBase !== "" && originOf$3(dsBase) !== void 0) for (const id of NATIVE_DEEPSEEK_IDS) {
		if (providers !== void 0 && asRecord(providers[id]) !== void 0) continue;
		hints[id] = dsBase;
	}
	return hints;
}
/**
* A rejected key and a broken endpoint need different copy in the UI, so HTTP
* statuses are classified rather than collapsed into one "failed" bucket.
*/
function failureKindForStatus(status) {
	if (status === 401 || status === 403) return "auth";
	return "http";
}
function messageOf(error) {
	if (error instanceof Error) return error.message;
	return String(error);
}
/**
* The whole network path for one reading: ask the adapter for a request, send it,
* decode JSON, hand the payload back to the adapter's pure parser, and translate
* every failure into a `SourceError` the UI knows how to phrase.
*/
async function readUsage(input, deps) {
	ensureActive(deps.signal);
	const requestInput = {
		mode: input.mode,
		apiKey: input.apiKey,
		now: deps.now?.() ?? Date.now(),
		...input.secret === void 0 ? {} : { secret: input.secret },
		...input.baseUrl === void 0 ? {} : { baseUrl: input.baseUrl },
		...input.pinnedBaseUrl === true ? { pinnedBaseUrl: true } : {},
		...input.userId === void 0 ? {} : { userId: input.userId },
		...input.variant === void 0 ? {} : { variant: input.variant }
	};
	if (input.source.id === "openai" && input.mode === "admin" || input.source.id === "newapi") {
		const timeoutMs = deps.timeoutMs ?? 15e3;
		const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : void 0;
		const fetchPage = async (request) => {
			ensureActive(deps.signal);
			const remaining = deadline === void 0 ? 0 : deadline - Date.now();
			if (deadline !== void 0 && remaining <= 0) throw new SourceError("network", "request timed out");
			const payload = await fetchPayload(request, {
				...deps,
				timeoutMs: remaining
			});
			ensureActive(deps.signal);
			if (deadline !== void 0 && Date.now() >= deadline) throw new SourceError("network", "request timed out");
			return payload;
		};
		const reading = input.source.id === "newapi" ? await readNewApiUsage(requestInput, fetchPage, deps.signal) : await readOpenAICosts(requestInput, fetchPage, deps.signal);
		ensureActive(deps.signal);
		if (deadline !== void 0 && Date.now() >= deadline) throw new SourceError("network", "request timed out");
		return reading;
	}
	const candidates = [input.source.request(requestInput), ...input.source.fallbackRequests?.(requestInput) ?? []];
	const failures = [];
	for (const [index, request] of candidates.entries()) {
		ensureActive(deps.signal);
		try {
			const payload = await fetchPayload(request, deps);
			ensureActive(deps.signal);
			return await mergeSupplements(input.source.parse(payload, input.mode, {
				...requestInput,
				requestUrl: request.url
			}), input.source, requestInput, deps);
		} catch (error) {
			ensureActive(deps.signal);
			const failure = toSourceError(error);
			failures.push(failure);
			if (index === candidates.length - 1) break;
		}
	}
	throw failures.find((failure) => failure.kind !== "network") ?? failures[0] ?? new SourceError("network", "no endpoint tried");
}
async function mergeSupplements(reading, source, requestInput, deps) {
	const supplements = source.supplements?.(requestInput) ?? [];
	if (supplements.length === 0) return reading;
	const merged = {
		...reading,
		balances: [...reading.balances],
		windows: [...reading.windows]
	};
	for (const supplement of supplements) {
		ensureActive(deps.signal);
		try {
			const payload = await fetchPayload(supplement.request, deps);
			ensureActive(deps.signal);
			const extra = supplement.parse(payload, requestInput.mode, {
				...requestInput,
				requestUrl: supplement.request.url
			});
			merged.balances.push(...extra.balances ?? []);
			merged.windows.push(...extra.windows ?? []);
			if (merged.currentMonthSpend === void 0 && extra.currentMonthSpend !== void 0) merged.currentMonthSpend = extra.currentMonthSpend;
		} catch (error) {
			ensureActive(deps.signal);
		}
	}
	return merged;
}
function toSourceError(error) {
	return error instanceof SourceError ? error : new SourceError("network", messageOf(error));
}
function ensureActive(signal) {
	if (signal?.aborted === true) throw new SourceError("network", "request aborted");
}
/** Consume fetch's decoded bytes incrementally, including chunked and compressed responses. */
async function readBody(response, signal) {
	const decoder = new TextDecoder();
	const tooLarge = () => new SourceError("parse", "Response body too large");
	const length = response.headers?.get("content-length");
	if (length != null && /^\d+$/.test(length.trim()) && Number(length) > 1048576) {
		response.body?.cancel().catch(() => {});
		throw tooLarge();
	}
	if (response.body == null) {
		const bytes = await response.arrayBuffer();
		if (bytes.byteLength > 1048576) throw tooLarge();
		return decoder.decode(bytes);
	}
	const reader = response.body.getReader();
	const cancel = () => {
		reader.cancel().catch(() => {});
	};
	signal?.addEventListener("abort", cancel, { once: true });
	let total = 0;
	let text = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			ensureActive(signal);
			if (done) return text + decoder.decode();
			total += value.byteLength;
			if (total > 1048576) {
				cancel();
				throw tooLarge();
			}
			text += decoder.decode(value, { stream: true });
		}
	} finally {
		signal?.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}
async function fetchPayload(request, deps) {
	ensureActive(deps.signal);
	const timeoutMs = deps.timeoutMs ?? 15e3;
	const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : void 0;
	const controller = deps.signal !== void 0 && timeout !== void 0 ? new AbortController() : void 0;
	const abortOwner = () => controller?.abort(deps.signal?.reason);
	const abortTimeout = () => controller?.abort(timeout?.reason);
	if (controller !== void 0) {
		deps.signal?.addEventListener("abort", abortOwner, { once: true });
		timeout?.addEventListener("abort", abortTimeout, { once: true });
	}
	const signal = controller?.signal ?? deps.signal ?? timeout;
	try {
		let response;
		try {
			response = await deps.fetch(request.url, {
				headers: request.headers,
				...request.method === void 0 ? {} : { method: request.method },
				...request.body === void 0 ? {} : { body: request.body },
				...signal === void 0 ? {} : { signal },
				redirect: "error"
			});
		} catch (error) {
			throw new SourceError("network", messageOf(error));
		}
		ensureActive(deps.signal);
		ensureActive(signal);
		if (!response.ok) {
			response.body?.cancel().catch(() => {});
			throw new SourceError(failureKindForStatus(response.status), `HTTP ${response.status}`);
		}
		let text;
		try {
			text = await readBody(response, signal);
		} catch (error) {
			ensureActive(deps.signal);
			ensureActive(signal);
			throw toSourceError(error);
		}
		ensureActive(deps.signal);
		ensureActive(signal);
		try {
			return JSON.parse(text);
		} catch {
			throw new SourceError("parse", "Invalid JSON response");
		}
	} finally {
		deps.signal?.removeEventListener("abort", abortOwner);
		timeout?.removeEventListener("abort", abortTimeout);
	}
}
/** Adapt `readUsage` to the shape `BalanceLineStore` expects. */
function createTargetReader(deps) {
	return (target, credentials, source, signal) => readUsage({
		source,
		mode: target.mode,
		apiKey: credentials.apiKey,
		...credentials.secret === void 0 ? {} : { secret: credentials.secret.value },
		...credentials.baseUrl === void 0 ? {} : { baseUrl: credentials.baseUrl },
		...credentials.baseUrlPinned === true ? { pinnedBaseUrl: true } : {},
		...target.userId === void 0 ? {} : { userId: target.userId },
		...target.variant === void 0 ? {} : { variant: target.variant }
	}, signal === void 0 ? deps : {
		...deps,
		signal
	});
}
// src/host/refresh.ts
function toSnapshotError(error, secrets) {
	const kind = error instanceof SourceError ? error.kind : "unknown";
	if (!(error instanceof Error)) return { kind };
	let message = error.message;
	for (const secret of secrets ?? []) {
		if (secret === void 0 || secret === "") continue;
		message = message.replaceAll(secret, "[redacted]");
	}
	return message === "" ? { kind } : {
		kind,
		detail: message
	};
}
function targetSignature(target, now) {
	return JSON.stringify(target === void 0 ? null : [
		target.key,
		target.sourceId,
		target.provider,
		target.mode,
		target.variant,
		target.baseUrl,
		target.baseUrlPinned === true,
		target.apiKeyRef,
		target.secretKeyRef,
		target.preferredRefs,
		target.userId,
		target.sourceId === "openai" && target.mode === "admin" ? utcMonthStart(now) : void 0
	]);
}
const USAGE_MODES = [
	"api",
	"account",
	"coding-plan",
	"admin"
];
/** Instance keys may carry a `:hash` suffix, so read source/mode from the fixed leading segments. */
function keyIdentity(key) {
	const [sourceId = "", rawMode] = key.split(":");
	return {
		sourceId,
		mode: USAGE_MODES.find((candidate) => candidate === rawMode) ?? "api"
	};
}
/**
* Holds the last known reading of every configured source and decides when to
* refresh it.
*
* The rules that matter for a plugin polling somebody else's billing endpoint:
* a reading that succeeded is reused until the minimum interval has passed; a
* failed attempt is never throttled (a retry may follow immediately); concurrent
* callers share one in-flight request; and a failure never replaces a good
* reading — it only marks it stale, so the status line can never show invented
* numbers.
*/
var BalanceLineStore = class {
	deps;
	readings = /* @__PURE__ */ new Map();
	succeededAt = /* @__PURE__ */ new Map();
	identities = /* @__PURE__ */ new Map();
	generations = /* @__PURE__ */ new Map();
	targetSignatures = /* @__PURE__ */ new Map();
	inflight = /* @__PURE__ */ new Map();
	requests = /* @__PURE__ */ new Map();
	owner = new AbortController();
	turnEndCancel;
	idleCancel;
	idleIntervalMs;
	stopped = false;
	constructor(deps) {
		this.deps = deps;
	}
	/** Clear an account grant immediately when the host signs out. */
	clear(key) {
		this.invalidate(key);
	}
	invalidate(key) {
		this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
		this.requests.get(key)?.abort();
		this.requests.delete(key);
		this.identities.delete(key);
		this.readings.delete(key);
		this.succeededAt.delete(key);
		this.inflight.delete(key);
	}
	currentTargets() {
		const targets = this.deps.targets().map((target) => ({ ...target }));
		const active = new Set(targets.map((target) => target.key));
		for (const key of this.targetSignatures.keys()) {
			if (active.has(key)) continue;
			this.invalidate(key);
			this.targetSignatures.delete(key);
		}
		for (const target of targets) {
			const signature = targetSignature(target, this.deps.clock.now());
			const previous = this.targetSignatures.get(target.key);
			if (previous !== void 0 && previous !== signature) this.invalidate(target.key);
			this.targetSignatures.set(target.key, signature);
		}
		return targets;
	}
	/** Everything known so far, keyed by target key. */
	snapshots() {
		if (this.stopped) return {};
		this.currentTargets();
		const result = {};
		for (const [key, snapshot] of this.readings) result[key] = snapshot;
		return result;
	}
	snapshot(key) {
		if (this.stopped) return void 0;
		this.currentTargets();
		return this.readings.get(key);
	}
	/** Refresh every configured target; failures are captured, never thrown. */
	async refreshAll() {
		if (this.stopped) return;
		await Promise.all(this.deps.targets().map((target) => this.refresh(target.key)));
	}
	/**
	* Refresh one target. Returns the cached snapshot when the minimum interval has
	* not elapsed yet, unless `force` is set.
	*/
	async refresh(key, options = {}) {
		if (this.stopped) return this.stoppedSnapshot(key);
		const signal = this.owner.signal;
		const target = this.currentTargets().find((candidate) => candidate.key === key);
		if (target === void 0) {
			const identity = keyIdentity(key);
			return {
				sourceId: identity.sourceId,
				mode: identity.mode,
				balances: [],
				windows: [],
				fetchedAt: this.deps.clock.now(),
				error: {
					kind: "config",
					detail: `unknown target ${key}`
				}
			};
		}
		const signature = targetSignature(target, this.deps.clock.now());
		const generationAtLookup = this.generations.get(key) ?? 0;
		const source = this.deps.findSource(target.sourceId);
		if (source === void 0) return this.fail(target, {
			kind: "config",
			detail: `unknown source ${target.sourceId}`
		}, this.readings.get(key));
		let credential;
		try {
			credential = await this.deps.credentials.resolve(target);
		} catch (error) {
			if (signal.aborted) return this.stoppedSnapshot(key);
			if (signature !== targetSignature(this.currentTargets().find((candidate) => candidate.key === key), this.deps.clock.now()) || (this.generations.get(key) ?? 0) !== generationAtLookup) return this.refresh(key, options);
			return this.fail(target, toSnapshotError(error), this.readings.get(key));
		}
		if (signal.aborted) return this.stoppedSnapshot(key);
		if (signature !== targetSignature(this.currentTargets().find((candidate) => candidate.key === key), this.deps.clock.now())) return this.refresh(key, options);
		const identity = createHash("sha256").update(JSON.stringify([
			target.sourceId,
			target.mode,
			source.fixedBaseUrl === true ? source.defaultBaseUrl(target.mode) : credential?.baseUrl ?? target.baseUrl ?? source.defaultBaseUrl(target.mode),
			source.fixedBaseUrl !== true && (credential?.baseUrlPinned === true || target.baseUrlPinned === true),
			credential?.ref ?? target.apiKeyRef,
			credential?.apiKey,
			credential?.identity,
			credential?.secret?.ref,
			credential?.secret?.value,
			target.userId,
			target.variant
		])).digest("hex");
		if ((this.generations.get(key) ?? 0) !== generationAtLookup && this.identities.get(key) !== identity) return this.refresh(key, options);
		if (this.identities.get(key) !== identity) {
			this.invalidate(key);
			this.identities.set(key, identity);
		}
		if (credential === void 0) return this.fail(target, {
			kind: "config",
			detail: target.mode === "account" ? "Sign in through Harness account settings" : "no credential configured"
		}, this.readings.get(key));
		const cached = this.readings.get(key);
		const lastSuccess = this.succeededAt.get(key);
		if (options.force !== true && cached !== void 0 && (options.onlyIfMissing === true || cached.error === void 0 && lastSuccess !== void 0 && this.deps.clock.now() - lastSuccess < this.deps.policy().minIntervalSeconds * 1e3)) return cached;
		const running = this.inflight.get(key);
		if (running !== void 0) return running;
		const generation = this.generations.get(key) ?? 0;
		const request = new AbortController();
		this.requests.set(key, request);
		const promise = this.run(target, credential, source, generation, request.signal, signal).finally(() => {
			if (this.inflight.get(key) === promise) this.inflight.delete(key);
			if (this.requests.get(key) === request) this.requests.delete(key);
		});
		this.inflight.set(key, promise);
		return promise;
	}
	async run(target, credential, source, generation, signal, lifetimeSignal) {
		const previous = this.readings.get(target.key);
		try {
			const reading = await this.deps.read(target, credential, source, signal);
			if (lifetimeSignal.aborted) return this.stoppedSnapshot(target.key);
			this.currentTargets();
			if (this.generations.get(target.key) !== generation) return this.refresh(target.key);
			const fetchedAt = this.deps.clock.now();
			const snapshot = {
				sourceId: target.sourceId,
				mode: target.mode,
				balances: reading.balances,
				windows: reading.windows,
				...reading.tokenUsage === void 0 ? {} : { tokenUsage: reading.tokenUsage },
				...reading.currentMonthSpend === void 0 ? {} : { currentMonthSpend: reading.currentMonthSpend },
				fetchedAt
			};
			this.readings.set(target.key, snapshot);
			this.succeededAt.set(target.key, fetchedAt);
			return snapshot;
		} catch (error) {
			if (lifetimeSignal.aborted) return this.stoppedSnapshot(target.key);
			this.currentTargets();
			if (this.generations.get(target.key) !== generation) return this.refresh(target.key);
			return this.fail(target, toSnapshotError(error, [credential.apiKey, credential.secret?.value]), previous);
		}
	}
	stoppedSnapshot(key) {
		const identity = keyIdentity(key);
		return {
			sourceId: identity.sourceId,
			mode: identity.mode,
			balances: [],
			windows: [],
			fetchedAt: this.deps.clock.now(),
			error: {
				kind: "config",
				detail: "refresh stopped"
			}
		};
	}
	fail(target, error, previous) {
		const snapshot = previous === void 0 ? {
			sourceId: target.sourceId,
			mode: target.mode,
			balances: [],
			windows: [],
			fetchedAt: this.deps.clock.now(),
			error
		} : {
			...previous,
			stale: true,
			error
		};
		this.readings.set(target.key, snapshot);
		return snapshot;
	}
	/**
	* A turn just finished: refresh shortly, so the provider has time to settle the
	* request we just paid for. Repeated calls within the window collapse into one.
	*/
	onTurnEnd() {
		if (this.turnEndCancel !== void 0) return;
		const cancel = this.deps.clock.after(this.deps.policy().turnEndDelayMs, () => {
			this.turnEndCancel = void 0;
			this.refreshAll();
		});
		this.turnEndCancel = cancel;
	}
	/** Apply a live policy edit without leaving the previous idle timer running. */
	reconfigure() {
		if (this.stopped) return;
		this.currentTargets();
		if (this.idleCancel === void 0) return;
		if (this.idleIntervalMs === this.deps.policy().intervalMinutes * 6e4) return;
		this.idleCancel();
		this.idleCancel = void 0;
		this.start();
	}
	/** Start the idle fallback timer; returns a stop function. */
	start() {
		this.stopped = false;
		if (this.owner.signal.aborted) this.owner = new AbortController();
		if (this.idleCancel === void 0) {
			const intervalMs = this.deps.policy().intervalMinutes * 6e4;
			this.idleIntervalMs = intervalMs;
			this.idleCancel = this.deps.clock.every(intervalMs, () => {
				this.refreshAll();
			});
		}
		return () => this.stop();
	}
	stop() {
		this.stopped = true;
		this.owner.abort();
		for (const key of this.targetSignatures.keys()) this.invalidate(key);
		this.turnEndCancel?.();
		this.turnEndCancel = void 0;
		this.idleCancel?.();
		this.idleCancel = void 0;
	}
};
// src/host/service.ts
/** Cordis service key the RPC gateway resolves. */
const BALANCE_LINE_SERVICE = "balanceLine";
/** RPC namespace; the wire endpoint is `<namespace>/<method>`. */
const BALANCE_LINE_RPC_NAMESPACE = "balanceLine";
/**
* The browser-facing face of the plugin. Tiny on purpose: one poll method and one
* credential-status method. Configuration is *not* here — the settings namespace
* already carries it to the browser over the platform's own transport.
*/
var BalanceLineService = class {
	deps;
	constructor(deps) {
		this.deps = deps;
	}
	/**
	* Initialize a missing account identity, otherwise report cached readings.
	* The host owns periodic/turn refreshes; polling this method cannot shorten
	* that cadence. Forcing is reserved for an explicit refresh.
	*
	* Settled rather than all: one unreachable provider must not blank the whole
	* status line for the others.
	*/
	async getState(force) {
		const options = force === true ? { force: true } : { onlyIfMissing: true };
		const seen = /* @__PURE__ */ new Set();
		for (let round = 0; round < 4; round += 1) {
			const pending = this.deps.targets().filter((target) => !seen.has(target.key));
			if (pending.length === 0) break;
			for (const target of pending) seen.add(target.key);
			const roundOptions = round === 0 ? options : {
				...options,
				force: false,
				onlyIfMissing: true
			};
			await Promise.allSettled(pending.map((target) => this.deps.store.refresh(target.key, roundOptions)));
		}
		const keyEnvs = this.deps.keyEnvs?.();
		return {
			sources: this.deps.catalog(),
			snapshots: this.deps.store.snapshots(),
			...this.deps.endpointHints === void 0 ? {} : { endpointHints: this.deps.endpointHints() },
			...keyEnvs === void 0 || Object.keys(keyEnvs).length === 0 ? {} : { keyEnvs },
			checkedAt: this.deps.now()
		};
	}
	/** Credential status per target key, never a secret value. */
	async describeCredentials() {
		const credentials = {};
		for (const target of this.deps.targets()) credentials[target.key] = await this.deps.describe(target);
		return { credentials };
	}
};
// src/host/settings.ts
/**
* The plugin's `Config`, which the 0.2 loader resolves from this module export
* (`entry.fiber.runtime.Config`), validates with `Config['~standard']`, and hands
* to `apply` as its second argument.
*
* Two deliberate choices, both about staying compatible with documents this
* plugin does not fully control:
*
* - **A volatile root.** The loader hands a volatile schema's value over as a live
*   reference, commits edits into it in place, and announces them as
*   `loader/volatile-update`. A non-volatile schema would instead find the config
*   "changed" on every settings write and remount the plugin.
* - **`any`, not a field-by-field object.** The settings service projects form
*   values *through* the schema, so a declared object schema silently drops every
*   field it does not declare — including keys a hand-edited document carries, and
*   including keys a future version adds. Validation stays where it has always
*   been: `normalizeConfig`, which is deliberately lenient, so a dirty document
*   still loads instead of failing the entry.
*/
const Config = z.any().volatile();
/**
* Keep a live snapshot of the plugin's own config.
*
* `reference` is `apply`'s second argument. On a host that does not model volatile
* config (or when the entry carries no schema) the loader passes nothing, and the
* plugin keeps its own defaults — the same graceful degradation the 0.1 path got
* from `ctx.inject(['settings'], …)`, which 0.2 no longer offers.
*/
function installBalanceLineSettings(ctx, reference, onConfig) {
	if (reference === void 0) return;
	const publish = () => {
		onConfig(normalizeConfig(reference.get()));
	};
	publish();
	ctx.on("loader/volatile-update", () => {
		publish();
	});
}
// src/host/targets.ts
/**
* The set of readings the plugin should keep fresh, in display order.
*
* Balance and quota are account-level, so providers resolving to the same account
* instance key collapse into a single target — the status line never shows the
* same account twice. Providers on different origins or explicit credential refs
* get distinct instance keys and never share a cached reading. Providers that are
* hidden, map to no known source, or ask for a mode the source cannot serve are
* skipped silently.
*/
function resolveTargets(rawConfig, options = {}) {
	const config = normalizeConfig(rawConfig);
	const sources = options.sources ?? ALL_SOURCES;
	const catalog = toSourceCatalog(sources);
	const targets = [];
	const seen = /* @__PURE__ */ new Set();
	const push = (resolution) => {
		const { sourceId, mode, key } = resolution;
		const source = sources.find((candidate) => candidate.id === sourceId);
		if (source === void 0 || !source.modes.includes(mode)) return;
		if (seen.has(key)) return;
		seen.add(key);
		targets.push({
			key,
			sourceId,
			provider: resolution.provider,
			mode,
			...source.fixedBaseUrl === true || resolution.baseUrl === void 0 ? {} : { baseUrl: resolution.baseUrl },
			...source.fixedBaseUrl !== true && resolution.baseUrlPinned === true ? { baseUrlPinned: true } : {},
			...resolution.apiKeyRef === void 0 ? {} : { apiKeyRef: resolution.apiKeyRef },
			...resolution.secretKeyRef === void 0 ? {} : { secretKeyRef: resolution.secretKeyRef },
			...resolution.userId === void 0 ? {} : { userId: resolution.userId },
			...resolution.variant === void 0 ? {} : { variant: resolution.variant }
		});
	};
	/**
	* The live runtime's provider ids, when known. `undefined` means the host
	* could not answer; an empty list is authoritative and stops stale targets.
	*/
	const live = options.providers === void 0 ? void 0 : new Set(options.providers);
	/**
	* Whether a stored entry may still produce requests. The entry itself is kept — a
	* provider that comes back keeps the mode the user chose for it — but a provider
	* DSH no longer has must not keep an account being polled behind an invisible row.
	*/
	const pollable = (provider) => live === void 0 || live.has(provider);
	const providers = /* @__PURE__ */ new Set();
	for (const provider of [...config.order, ...Object.keys(config.providers)]) if (pollable(provider)) providers.add(provider);
	for (const provider of options.providers ?? []) providers.add(provider);
	for (const provider of providers) {
		const resolution = resolveProvider({
			provider,
			config,
			catalog,
			...options.endpointHints?.[provider] === void 0 ? {} : { endpointHint: options.endpointHints[provider] },
			...options.keyEnvs?.[provider] === void 0 ? {} : { ownerKeyEnv: options.keyEnvs[provider] }
		});
		if (resolution.sourceId !== null && resolution.mode !== null && resolution.key !== void 0) push({
			...resolution,
			sourceId: resolution.sourceId,
			mode: resolution.mode,
			key: resolution.key
		});
	}
	return targets;
}
// src/index.ts
const name = "balance-line";
/** `std:timer` is what provides `ctx.timeout` / `ctx.interval` on DSH 0.4+. */
const inject = ["std:timer"];
/** The shared volatile-reference protocol (`cosmokit.volatile.write`). */
const VOLATILE_WRITE = Symbol.for("cosmokit.volatile.write");
/** Whether a loader config value is a live volatile reference rather than data. */
function isVolatileRef(value) {
	return typeof value === "object" && value !== null && VOLATILE_WRITE in value && typeof value.get === "function";
}
/**
* Detach a loader config: volatile fields are live references, and a snapshot is
* only useful once they are read out. Mirrors the platform's own `plainConfig`,
* including its refusal to guard against cycles (config cannot contain one).
*/
function plainConfig(value) {
	if (isVolatileRef(value)) return plainConfig(value.get());
	if (Array.isArray(value)) return value.map((item) => plainConfig(item));
	if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plainConfig(item)]));
	return value;
}
/**
* Another plugin's resolved config, by profile entry id.
*
* DSH 0.1 answered this from `settings.get(namespace)`; 0.2 derives every
* namespace from the entry that owns it, so the resolved value lives on that
* entry's fiber (the same place the platform's settings service reads it).
* A host without a config editor degrades to `undefined`, which is what this
* plugin's provider refinement has always done when a namespace was absent.
*/
function readNamespace(ctx, namespace) {
	const editor = ctx.get("configEditor");
	if (typeof editor?.entries !== "function") return void 0;
	try {
		const entry = editor.entries().find((candidate) => candidate.options?.id === namespace);
		return entry?.fiber?.config === void 0 ? void 0 : plainConfig(entry.fiber.config);
	} catch {
		return;
	}
}
/**
* Credential access through the host's credential provider. A provider that is
* absent or throws counts as "service unavailable" for the fallback wrapper; a
* normal platform answer (including "not configured") is never overridden.
* Without fallback, errors degrade to "not configured" rather than crashing a
* refresh loop.
*/
function createCredentialLookup(ctx, fallback = {}) {
	const platform = {
		resolve: async (ref) => {
			const provider = ctx.get("credentials");
			if (provider === void 0) throw new Error("credentials service unavailable");
			return await provider.resolve(ref);
		},
		describe: async (ref) => {
			const provider = ctx.get("credentials");
			if (provider === void 0) throw new Error("credentials service unavailable");
			return await provider.describe(ref);
		}
	};
	if (fallback === false) return {
		resolve: async (ref) => {
			try {
				return await platform.resolve(ref);
			} catch {
				return;
			}
		},
		describe: async (ref) => {
			try {
				return await platform.describe(ref);
			} catch {
				return {
					configured: false,
					writable: false
				};
			}
		}
	};
	return withCredentialFallback(platform, fallback);
}
/**
* Publish the service under the name the RPC gateway resolves.
*
* The binding shape is exact and unforgiving (`dsh-api-gateway`'s `readBinding`):
*   - `service` must be the service OBJECT itself, not its name;
*   - `serviceKey` must be the registered name;
*   - `namespace` must equal the RPC namespace.
* A mismatch fails every dispatch with `gateway/binding-invalid` — which looks
* like "the plugin silently returns nothing" from the browser. Non-enumerable so
* it stays out of any serialization of the service.
*/
function provideBalanceLine(ctx, service) {
	Object.defineProperty(service, "typertRemote", {
		configurable: false,
		enumerable: false,
		writable: false,
		value: {
			service,
			serviceKey: BALANCE_LINE_SERVICE,
			namespace: BALANCE_LINE_RPC_NAMESPACE
		}
	});
	ctx.provide(BALANCE_LINE_SERVICE, service);
	return service;
}
function isTurnEnd(event) {
	return event !== null && typeof event === "object" && event.type === "turn/end";
}
/** Wire the whole host half; exported so tests can drive it with a fake context. */
function createBalanceLine(ctx, deps = {}) {
	const now = deps.now ?? (() => Date.now());
	const fetchImpl = deps.fetch ?? globalThis.fetch;
	const catalog = toSourceCatalog(ALL_SOURCES);
	const lookup = createCredentialLookup(ctx, deps.credentialFallback ?? {});
	let config = DEFAULT_CONFIG;
	let reconfigure = () => {};
	installBalanceLineSettings(ctx, deps.config, (next) => {
		config = next;
		reconfigure();
	});
	/**
	* The plugin's own configuration says nothing about which providers exist, so
	* ask the host's LLM runtime. This is what makes zero configuration work: a
	* provider nobody configured still resolves to its suggested source.
	*/
	const providerFacts = () => {
		let ids;
		try {
			const llm = ctx.get("llm");
			if (typeof llm?.listProviders === "function") {
				ids = [];
				for (const provider of llm.listProviders()) if (typeof provider?.id === "string" && provider.id !== "") ids.push(provider.id);
			}
		} catch {
			ids = void 0;
		}
		const piAiSettings = readNamespace(ctx, "llm-pi-ai");
		const deepseekSettings = readNamespace(ctx, "llm-deepseek") ?? readNamespace(ctx, "llm-deepseek-api-key");
		return {
			ids,
			hints: providerEndpointHints(piAiSettings, deepseekSettings),
			keyEnvs: providerKeyEnvs(piAiSettings, deepseekSettings, config)
		};
	};
	const targets = () => {
		const { ids, hints, keyEnvs } = providerFacts();
		return resolveTargets(config, {
			providers: ids,
			endpointHints: hints,
			keyEnvs
		}).map((target) => {
			const ref = target.provider === void 0 ? void 0 : keyEnvs[target.provider];
			return {
				...target,
				preferredRefs: ref === void 0 ? [] : [ref]
			};
		});
	};
	const optionsFor = (target) => {
		const overrideRef = target.apiKeyRef;
		if (target.mode === "admin") return {
			...overrideRef === void 0 ? {} : { overrideRef },
			preferredRefs: [],
			allowDefaultRefs: false
		};
		const sourceEntry = catalog.find((candidate) => candidate.id === target.sourceId);
		const endpointOrigin = originOf$3(target.baseUrl);
		const defaultOrigins = officialOriginsFor(sourceEntry, target.mode);
		return {
			...overrideRef === void 0 ? {} : { overrideRef },
			...target.secretKeyRef === void 0 ? {} : { secretKeyRef: target.secretKeyRef },
			preferredRefs: target.preferredRefs ?? [],
			allowDefaultRefs: (target.preferredRefs?.length ?? 0) === 0 && (target.baseUrl === void 0 || endpointOrigin !== void 0 && defaultOrigins.includes(endpointOrigin))
		};
	};
	const account = () => ctx.get("deepseekAccount");
	const httpReader = createTargetReader({
		fetch: fetchImpl,
		now
	});
	const store = new BalanceLineStore({
		clock: {
			now,
			after: (ms, fn) => ctx.timeout(fn, ms),
			every: (ms, fn) => ctx.interval(fn, ms)
		},
		policy: () => config.refresh,
		targets,
		findSource,
		credentials: { resolve: async (target) => {
			if (target.sourceId === "deepseek" && target.mode === "account") return resolveAccountCredential(account());
			const source = findSource(target.sourceId);
			if (source === void 0) return void 0;
			const resolved = await resolveApiKey(source, target.mode, optionsFor(target), lookup);
			if (resolved === void 0) return void 0;
			const needsSecret = (source.secretRefs?.(target.mode)?.length ?? 0) > 0;
			const secret = needsSecret ? await resolveSecret(source, target.mode, lookup, target.secretKeyRef) : void 0;
			if (needsSecret && secret === void 0) return void 0;
			const withSecret = secret === void 0 ? resolved : {
				...resolved,
				secret
			};
			if (target.baseUrl === void 0 || source.fixedBaseUrl === true) return withSecret;
			return {
				...withSecret,
				baseUrl: target.baseUrl,
				...target.baseUrlPinned === true ? { baseUrlPinned: true } : {}
			};
		} },
		read: (target, credential, source, signal) => target.sourceId === "deepseek" && target.mode === "account" ? readAccountBalance(account(), credential, () => store.clear(target.key)) : httpReader(target, credential, source, signal)
	});
	reconfigure = () => store.reconfigure();
	ctx.on("deepseek-account/signed-out", () => {
		for (const target of targets()) if (target.sourceId === "deepseek" && target.mode === "account") store.clear(target.key);
	});
	const service = new BalanceLineService({
		store,
		targets,
		catalog: () => catalog,
		endpointHints: () => Object.fromEntries(Object.entries(providerFacts().hints).flatMap(([provider, endpoint]) => {
			const hint = endpointHintOf(endpoint);
			return hint === void 0 ? [] : [[provider, hint]];
		})),
		keyEnvs: () => providerFacts().keyEnvs,
		describe: async (target) => {
			if (target.sourceId === "deepseek" && target.mode === "account") return describeAccount(account());
			const source = findSource(target.sourceId);
			if (source === void 0) return {
				candidates: [],
				configured: false
			};
			return describeCredentials(source, target.mode, optionsFor(target), lookup);
		},
		now
	});
	ctx.on("session/event", (...args) => {
		if (isTurnEnd(args[1])) store.onTurnEnd();
	});
	ctx.effect(() => store.start(), "dsh-balance-line: refresh scheduling");
	return provideBalanceLine(ctx, service);
}
/**
* Cordis entry point. The second argument is the loader's resolved config for this
* entry — a live reference, because the exported schema is a volatile root.
*/
function apply(ctx, config) {
	createBalanceLine(ctx, { config });
}
export { Config, apply, createBalanceLine, createCredentialLookup, inject, isVolatileRef, name, plainConfig, provideBalanceLine };
