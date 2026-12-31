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
const BALANCE_PATH = "/user/balance";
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
			url: `${normalizeBaseUrl(input.baseUrl) ?? DEFAULT_BASE_URL$2}${BALANCE_PATH}`,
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
function asRecord$7(value) {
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
	const root = asRecord$7(value) ?? {};
	const defaults = DEFAULT_CONFIG.refresh;
	return {
		intervalMinutes: clampInt(root.intervalMinutes, 1, 1440, defaults.intervalMinutes),
		turnEndDelayMs: clampInt(root.turnEndDelayMs, 0, 6e4, defaults.turnEndDelayMs),
		minIntervalSeconds: clampInt(root.minIntervalSeconds, 0, 3600, defaults.minIntervalSeconds)
	};
}
function normalizeDisplay(value) {
	const root = asRecord$7(value) ?? {};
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
	const root = asRecord$7(value);
	if (root === void 0) return {};
	const providers = {};
	for (const [id, raw] of Object.entries(root)) {
		if (!isSafeKey(id)) continue;
		const entry = asRecord$7(raw);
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
	const root = asRecord$7(raw) ?? {};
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
	for (const hint of PROVIDER_HINTS) if (hint.pattern.test(normalized)) return hint.sourceId;
	if (baseUrl === void 0) return normalized === "openai" || normalized === "openai-official" ? "openai" : void 0;
	let host;
	try {
		host = new URL(baseUrl.trim()).host.toLowerCase();
	} catch {
		return;
	}
	for (const hint of HOST_HINTS) if (hint.pattern.test(host)) return hint.sourceId;
}
// src/shared/providers.ts
/**
* The scheme+host of a declared endpoint. A DSH provider profile's `baseURL` is an
* *API* base (`https://api.z.ai/api/paas/v4`), while every adapter here appends its
* own path to a bare origin, so only the origin is usable as our endpoint.
*/
function originOf(url) {
	if (url === void 0) return void 0;
	try {
		const parsed = new URL(url.trim());
		return parsed.origin === "null" ? void 0 : parsed.origin;
	} catch {
		return;
	}
}
/** Kimi Code and Moonshot use distinct keys and billing endpoints. */
function kimiMode(provider, endpoint) {
	const origin = originOf(endpoint);
	if (origin !== void 0) {
		const host = new URL(origin).hostname;
		if (host === "api.kimi.com" || host === "api.kimi.ai") return "coding-plan";
		if (host === "api.moonshot.cn" || host === "api.moonshot.ai") return "api";
	}
	return /(?:^|[^a-z])kimi[-_ ]?(?:for[-_ ]?coding|coding|code)(?:$|[^a-z])/i.test(provider) ? "coding-plan" : "api";
}
function withTarget(resolution) {
	if (resolution.sourceId === null || resolution.mode === null) return resolution;
	return {
		...resolution,
		key: `${resolution.sourceId}:${resolution.mode}`
	};
}
/**
* Resolve one provider. `auto` picks the source the provider id (or its endpoint)
* suggests and that source's primary mode, so a provider DSH already has a key
* for starts working without touching the settings page.
*/
function resolveProvider(input) {
	const entry = Object.hasOwn(input.config.providers, input.provider) ? input.config.providers[input.provider] : void 0;
	const accountMode = entry?.mode === "account" || (entry?.mode ?? "auto") === "auto" && input.provider === "deepseek-account";
	let sourceId = entry?.sourceId ?? suggestSourceId(input.provider, accountMode ? void 0 : entry?.baseUrl ?? input.endpointHint) ?? null;
	const declared = originOf(input.endpointHint);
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
	if (entry?.mode === "admin" && sourceId === "openai" && source.modes.includes("admin")) return withTarget({
		provider: input.provider,
		sourceId,
		mode: "admin",
		reason: "configured",
		baseUrl: "https://api.openai.com",
		baseUrlPinned: true,
		...entry.adminKeyRef === void 0 ? {} : { apiKeyRef: entry.adminKeyRef }
	});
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
		return withTarget({
			...base,
			sourceId,
			mode: entry.mode,
			reason: "configured"
		});
	}
	if (source.requiresBaseUrl && baseUrl === void 0) return {
		...base,
		sourceId,
		mode: null,
		reason: "needs-endpoint"
	};
	const mode = sourceId === "deepseek" && input.provider === "deepseek-account" ? "account" : sourceId === "kimi" ? kimiMode(input.provider, baseUrl) : source.modes.find((mode) => mode !== "admin");
	if (mode === void 0 || !source.modes.includes(mode)) return {
		...base,
		sourceId,
		mode: null,
		reason: "unsupported"
	};
	return withTarget({
		...base,
		sourceId,
		mode,
		reason: "auto"
	});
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
function asRecord$6(value) {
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
	const root = asRecord$6(payload);
	rejectErrorEnvelope(root);
	const nested = root === void 0 ? void 0 : asRecord$6(root.data);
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
	const root = asRecord$6(payload);
	if (root === void 0) throw new SourceError("parse", "Kimi Code usage response is not a JSON object");
	rejectErrorEnvelope(root);
	const found = /* @__PURE__ */ new Map();
	const usages = asRecord$6(root.usages);
	for (const [field, id] of [
		["limit_5h", "5h"],
		["limit_7d", "7d"],
		["limit_month_total", "month"],
		["limit_month_code", "month-code"]
	]) {
		const pool = asRecord$6(usages?.[field]);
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
	const usage = asRecord$6(root.usage);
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
		const row = asRecord$6(raw);
		const detail = row === void 0 ? void 0 : asRecord$6(row.detail);
		if (detail === void 0) continue;
		const usedPercent = percentFrom(detail);
		if (usedPercent === null) continue;
		const id = windowIdFrom(asRecord$6(row?.window));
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
function asRecord$5(value) {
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
	const root = asRecord$5(payload);
	if (root === void 0) throw new SourceError("parse", "OpenCode usage response is not a JSON object");
	const usage = asRecord$5(root.usage) ?? asRecord$5(asRecord$5(root.data)?.usage);
	if (usage === void 0) throw new SourceError("parse", "OpenCode usage response carries no usage windows");
	const windows = [];
	for (const [key, id] of WINDOW_IDS) {
		const entry = asRecord$5(usage[key]);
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
function asRecord$4(value) {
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
	const free = asRecord$4(asRecord$4(asRecord$4(payload)?.data)?.free_model_daily_requests);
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
		const data = asRecord$4(asRecord$4(payload)?.data);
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
* Volcengine (火山引擎) account balance, read from the Billing OpenAPI.
*
* This vendor is the odd one out among our sources: it authenticates with a
* signed **Access Key / Secret Key pair**, not a bearer token, because its
* OpenAPI predates the token convention the model vendors use. The pair is
* declared as `credentialRefs` + `secretRefs` so the generic credential
* pipeline resolves both halves.
*
* The API key that Ark inference uses (`VOLCES_API_KEY`) cannot read a balance —
* it is scoped to model calls. A balance read needs the AK/SK from the console's
* 「访问控制 → 密钥管理」.
*
* Signing is Volcengine's V4 (an AWS-SigV4-shaped scheme), verified against the
* documented request shape for `QueryBalanceAcct`:
*
*   GET https://billing.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01
*   -> Result.{AvailableBalance, CashBalance, ArrearsBalance, FreezeAmount, Currency}
*
* Two details are easy to get wrong and both are load-bearing: the signed header
* set for a GET omits `content-type` (there is no body), and the canonical query
* must be sorted by key and RFC 3986 encoded — the exact string used for signing
* is the one sent on the wire.
*/
const HOST = "billing.volcengineapi.com";
const SERVICE = "billing";
const REGION = "cn-north-1";
const VERSION = "2022-01-01";
const ACTION = "QueryBalanceAcct";
/** A GET carries no body, so `content-type` is not part of the signature. */
const SIGNED_HEADERS = "host;x-content-sha256;x-date";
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
	const query = [["Action", ACTION], ["Version", VERSION]].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${uriEncode(key)}=${uriEncode(value)}`).join("&");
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
function asRecord$2(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** Error codes that mean "this AK/SK pair is wrong", not "the endpoint failed". */
const AUTH_CODES = /auth|signature|accessdenied|forbidden|credential|accesskey/i;
const volcengine = {
	id: "volcengine",
	displayName: "Volcengine 火山引擎",
	modes: ["api"],
	/** The Access Key is the primary half; the Secret Key arrives via `secretRefs`. */
	credentialRefs: () => ["VOLC_ACCESS_KEY"],
	secretRefs: () => ["VOLC_SECRET_KEY"],
	defaultBaseUrl: () => `https://${HOST}`,
	/** Signing is bound to the official billing host; user `baseUrl` is ignored. */
	fixedBaseUrl: true,
	request(input) {
		const accessKey = input.apiKey.trim();
		const secretKey = (input.secret ?? "").trim();
		if (accessKey === "" || secretKey === "") throw new SourceError("config", "volcengine needs an Access Key and Secret Key pair (VOLC_ACCESS_KEY / VOLC_SECRET_KEY)");
		const signed = signBalanceRequest(accessKey, secretKey, input.now ?? Date.now());
		return {
			url: `https://${HOST}/?${signed.query}`,
			headers: signed.headers,
			redirect: "error"
		};
	},
	parse(payload, _mode) {
		const root = asRecord$2(payload);
		if (root === void 0) throw new SourceError("parse", "volcengine balance response is not a JSON object");
		const envelope = asRecord$2(asRecord$2(root.ResponseMetadata)?.Error);
		const rawCode = envelope?.Code;
		if (envelope !== void 0 && typeof rawCode === "string" && rawCode.trim() !== "") {
			const code = /^[A-Za-z0-9._-]{1,64}$/.test(rawCode.trim()) ? rawCode.trim() : "Error";
			throw new SourceError(AUTH_CODES.test(code) ? "auth" : "http", `volcengine ${code}`);
		}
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
// src/host/sources/index.ts
/** Every data source shipped in v1, in the order the settings page lists them. */
const ALL_SOURCES = [
	deepseek,
	{
		id: "zai",
		displayName: "z.ai / GLM",
		modes: ["coding-plan"],
		credentialRefs: () => [
			"ZAI_API_KEY",
			"GLM_API_KEY",
			"ZHIPU_API_KEY"
		],
		defaultBaseUrl: () => CN_BASE_URL,
		request(input) {
			return quotaRequest(normalizeBaseUrl(input.baseUrl) ?? CN_BASE_URL, input.apiKey);
		},
		/**
		* Try the other region unless the user pinned an endpoint themselves: a declared
		* host is a strong hint, but a wrong region guess is exactly what the mirror is
		* there to survive.
		*/
		fallbackRequests(input) {
			if (input.pinnedBaseUrl === true) return [];
			return [quotaRequest((normalizeBaseUrl(input.baseUrl) ?? CN_BASE_URL) === GLOBAL_BASE_URL ? CN_BASE_URL : GLOBAL_BASE_URL, input.apiKey)];
		},
		parse(payload, _mode) {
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
	openai,
	volcengine,
	openrouter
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
		for (const mode of source.modes) {
			const base = source.defaultBaseUrl(mode);
			if (base !== void 0) defaultBaseUrl[mode] = base;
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
			credentialRefs
		};
		if (source.fixedBaseUrl === true) entry.fixedBaseUrl = true;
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
			const targetOrigin = originOf(input.baseUrl);
			const declaredOrigin = originOf(baseUrl);
			if (targetOrigin === void 0 || declaredOrigin === void 0 || targetOrigin !== declaredOrigin) return [];
		}
		ref = profile.apiKeyEnv;
	} else if (input.sourceId === "deepseek" && ["deepseek", "deepseek-official"].includes(input.provider)) {
		if (input.baseUrl !== void 0 && originOf(input.baseUrl) !== "https://api.deepseek.com") return [];
		ref = asRecord(input.deepseekSettings)?.apiKeyEnv;
	}
	return typeof ref === "string" && ref.trim() !== "" ? [ref.trim()] : [];
}
/**
* The endpoint each configured DSH provider declares (`llm-pi-ai` profiles carry a
* `baseURL`). Its origin also supplies the account request endpoint, and a
* sanitized origin is shared with the browser for consistent resolution.
*/
function providerEndpointHints(piAiSettings) {
	const providers = asRecord(asRecord(piAiSettings)?.providers);
	const hints = {};
	if (providers === void 0) return hints;
	for (const [providerId, raw] of Object.entries(providers)) {
		const profile = asRecord(raw);
		const baseUrl = profile === void 0 ? void 0 : profile.baseURL;
		if (typeof baseUrl !== "string") continue;
		const trimmed = baseUrl.trim();
		if (trimmed !== "") hints[providerId] = trimmed;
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
		...input.pinnedBaseUrl === true ? { pinnedBaseUrl: true } : {}
	};
	if (input.source.id === "openai" && input.mode === "admin") {
		const timeoutMs = deps.timeoutMs ?? 15e3;
		const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : void 0;
		const reading = await readOpenAICosts(requestInput, async (request) => {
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
		}, deps.signal);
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
			return await mergeSupplements(input.source.parse(payload, input.mode, requestInput), input.source, requestInput, deps);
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
			const extra = supplement.parse(payload, requestInput.mode, requestInput);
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
				...signal === void 0 ? {} : { signal },
				redirect: "error"
			});
		} catch (error) {
			throw new SourceError("network", messageOf(error));
		}
		ensureActive(deps.signal);
		ensureActive(signal);
		if (!response.ok) throw new SourceError(failureKindForStatus(response.status), `HTTP ${response.status}`);
		const contentLength = response.headers?.get("content-length");
		if (contentLength != null && /^\d+$/.test(contentLength.trim()) && Number(contentLength.trim()) > 1048576) throw new SourceError("parse", "Response body too large");
		let bytes;
		try {
			bytes = await response.arrayBuffer();
		} catch (error) {
			ensureActive(deps.signal);
			ensureActive(signal);
			throw new SourceError("network", messageOf(error));
		}
		ensureActive(deps.signal);
		ensureActive(signal);
		if (bytes.byteLength > 1048576) throw new SourceError("parse", "Response body too large");
		try {
			return JSON.parse(new TextDecoder().decode(bytes));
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
		...credentials.baseUrlPinned === true ? { pinnedBaseUrl: true } : {}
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
		target.baseUrl,
		target.baseUrlPinned === true,
		target.apiKeyRef,
		target.preferredRefs,
		target.mode === "admin" ? utcMonthStart(now) : void 0
	]);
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
		if (target === void 0) return {
			sourceId: key.split(":")[0] ?? "",
			mode: key.endsWith(":account") ? "account" : key.endsWith(":coding-plan") ? "coding-plan" : key.endsWith(":admin") ? "admin" : "api",
			balances: [],
			windows: [],
			fetchedAt: this.deps.clock.now(),
			error: {
				kind: "config",
				detail: `unknown target ${key}`
			}
		};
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
			credential?.secret?.value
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
		return {
			sourceId: key.split(":")[0] ?? "",
			mode: key.endsWith(":account") ? "account" : key.endsWith(":coding-plan") ? "coding-plan" : key.endsWith(":admin") ? "admin" : "api",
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
		await Promise.allSettled(this.deps.targets().map((target) => this.deps.store.refresh(target.key, options)));
		return {
			sources: this.deps.catalog(),
			snapshots: this.deps.store.snapshots(),
			...this.deps.endpointHints === void 0 ? {} : { endpointHints: this.deps.endpointHints() },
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
function targetKey(sourceId, mode) {
	return `${sourceId}:${mode}`;
}
/**
* The set of readings the plugin should keep fresh, in display order.
*
* Balance and quota are account-level, so several providers sharing one source
* and mode collapse into a single target — the status line never shows the same
* account twice. Providers that are hidden, map to no known source, or ask for a
* mode the source cannot serve are skipped silently.
*/
function resolveTargets(rawConfig, options = {}) {
	const config = normalizeConfig(rawConfig);
	const sources = options.sources ?? ALL_SOURCES;
	const catalog = toSourceCatalog(sources);
	const targets = [];
	const seen = /* @__PURE__ */ new Set();
	const push = (sourceId, mode, endpoint) => {
		const source = sources.find((candidate) => candidate.id === sourceId);
		if (source === void 0 || !source.modes.includes(mode)) return;
		const key = targetKey(sourceId, mode);
		if (seen.has(key)) return;
		seen.add(key);
		targets.push({
			key,
			sourceId,
			provider: endpoint?.provider,
			mode,
			...source.fixedBaseUrl === true || endpoint?.baseUrl === void 0 ? {} : { baseUrl: endpoint.baseUrl },
			...source.fixedBaseUrl !== true && endpoint?.pinned === true ? { baseUrlPinned: true } : {},
			...endpoint?.apiKeyRef === void 0 ? {} : { apiKeyRef: endpoint.apiKeyRef },
			...endpoint?.secretKeyRef === void 0 ? {} : { secretKeyRef: endpoint.secretKeyRef }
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
			...options.endpointHints?.[provider] === void 0 ? {} : { endpointHint: options.endpointHints[provider] }
		});
		if (resolution.sourceId !== null && resolution.mode !== null) push(resolution.sourceId, resolution.mode, {
			provider,
			...resolution.baseUrl === void 0 ? {} : { baseUrl: resolution.baseUrl },
			...resolution.baseUrlPinned === true ? { pinned: true } : {},
			...resolution.apiKeyRef === void 0 ? {} : { apiKeyRef: resolution.apiKeyRef },
			...resolution.secretKeyRef === void 0 ? {} : { secretKeyRef: resolution.secretKeyRef }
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
		return {
			ids,
			hints: providerEndpointHints(readNamespace(ctx, "llm-pi-ai"))
		};
	};
	const targets = () => {
		const { ids, hints } = providerFacts();
		return resolveTargets(config, {
			providers: ids,
			endpointHints: hints
		}).map((target) => ({
			...target,
			preferredRefs: providerCredentialRefs({
				sourceId: target.sourceId,
				provider: target.provider,
				baseUrl: target.baseUrl,
				mode: target.mode,
				config,
				deepseekSettings: readNamespace(ctx, "llm-deepseek") ?? readNamespace(ctx, "llm-deepseek-api-key"),
				piAiSettings: readNamespace(ctx, "llm-pi-ai")
			})
		}));
	};
	const optionsFor = (target) => {
		const overrideRef = target.apiKeyRef;
		if (target.mode === "admin") return {
			...overrideRef === void 0 ? {} : { overrideRef },
			preferredRefs: [],
			allowDefaultRefs: false
		};
		const source = findSource(target.sourceId);
		const origin = originOf(target.baseUrl);
		const defaultOrigins = source === void 0 ? [] : [originOf(source.defaultBaseUrl(target.mode)), ...(source.fallbackRequests?.({
			mode: target.mode,
			apiKey: ""
		}) ?? []).map((request) => originOf(request.url))];
		return {
			...overrideRef === void 0 ? {} : { overrideRef },
			...target.secretKeyRef === void 0 ? {} : { secretKeyRef: target.secretKeyRef },
			preferredRefs: target.preferredRefs ?? [],
			allowDefaultRefs: (target.preferredRefs?.length ?? 0) === 0 && (target.baseUrl === void 0 || origin !== void 0 && defaultOrigins.includes(origin))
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
	ctx.on("deepseek-account/signed-out", () => store.clear("deepseek:account"));
	const service = new BalanceLineService({
		store,
		targets,
		catalog: () => catalog,
		endpointHints: () => Object.fromEntries(Object.entries(providerFacts().hints).flatMap(([provider, endpoint]) => {
			const origin = originOf(endpoint);
			return origin === void 0 ? [] : [[provider, origin]];
		})),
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
