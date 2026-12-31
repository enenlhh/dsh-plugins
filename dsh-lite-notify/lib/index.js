import z from "@deepseek-ai/schemastery";
import { provideNotifierState } from "./typert.js";
// src/host/settings.ts
/**
* The plugin's `Config`, resolved by the loader from this export
* (`entry.fiber.runtime.Config`) and served to the settings editor. Without it
* the namespace is never projected and every client write fails.
*
* - **A volatile root** (mirrors `dsh-balance-line`): the loader hands the value
*   over as a live reference and commits edits in place; a non-volatile schema
*   would consider the config changed on every settings write and remount the
*   plugin.
* - **`any`, not a field-by-field object**: the settings service projects values
*   *through* the schema, so a declared object schema silently drops fields a
*   hand-edited document carries, including keys a future version adds.
*   Validation stays in the client's lenient `normalizeConfig`.
*/
const Config = z.any().volatile();
// src/shared/config.ts
const DEFAULT_CONFIG = {
	enabled: true,
	condition: "unfocused",
	events: {
		completed: true,
		failed: true,
		approval: true,
		question: true
	},
	sound: true,
	titleFlash: true,
	bodyMode: "reply-preview",
	summaryModel: void 0,
	summaryPrompt: void 0
};
const CONDITIONS = ["unfocused", "always"];
function asRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function boolOr(value, fallback) {
	if (typeof value === "boolean") return value;
	if (value === 0 || value === 1) return value === 1;
	if (value === "true") return true;
	if (value === "false") return false;
	return fallback;
}
function cleanString(value) {
	return typeof value === "string" ? value.trim() : "";
}
function normalizeBodyMode(value) {
	const raw = typeof value === "string" ? value : "";
	return [
		"session-name",
		"reply-preview",
		"llm-summary"
	].includes(raw) ? raw : DEFAULT_CONFIG.bodyMode;
}
function normalizeSummaryModel(value) {
	const root = asRecord(value) ?? {};
	const provider = cleanString(root.provider);
	const model = cleanString(root.model);
	return provider !== "" && model !== "" ? {
		provider,
		model
	} : void 0;
}
function normalizeSummaryPrompt(value) {
	const text = typeof value === "string" ? value.trim() : "";
	return text === "" ? void 0 : text;
}
function normalizeEvents(value) {
	const root = asRecord(value) ?? {};
	const defaults = DEFAULT_CONFIG.events;
	return {
		completed: boolOr(root.completed, defaults.completed),
		failed: boolOr(root.failed, defaults.failed),
		approval: boolOr(root.approval, defaults.approval),
		question: boolOr(root.question, defaults.question)
	};
}
/**
* Turn whatever the hand-editable settings document contains into a usable
* config. Deliberately never throws: a dirty section must not block the plugin
* from loading. Malformed pieces fall back to defaults instead.
*/
function normalizeConfig(raw) {
	const root = asRecord(raw) ?? {};
	const rawCondition = typeof root.condition === "string" ? root.condition : "";
	return {
		enabled: boolOr(root.enabled, DEFAULT_CONFIG.enabled),
		condition: CONDITIONS.includes(rawCondition) ? rawCondition : DEFAULT_CONFIG.condition,
		events: normalizeEvents(root.events),
		sound: boolOr(root.sound, DEFAULT_CONFIG.sound),
		titleFlash: boolOr(root.titleFlash, DEFAULT_CONFIG.titleFlash),
		bodyMode: normalizeBodyMode(root.bodyMode),
		summaryModel: normalizeSummaryModel(root.summaryModel),
		summaryPrompt: normalizeSummaryPrompt(root.summaryPrompt)
	};
}
// src/host/summary.ts
/**
* The host-side AI summary engine (notification body mode `llm-summary`).
*
* On `turn/end` the engine reads the session's last assistant message and asks
* the configured model for a one-line condensation. The client fetches the
* result over the `notifierState` remote before notifying.
*
* Freshness contract (this is what makes the body describe the turn that just
* finished rather than the previous one): every stored summary bumps a
* per-session `generation`. The client first peeks the current generation,
* then requests `generation >= peeked + 1`; the engine long-polls up to
* `maxWaitMs` (capped at {@link MAX_WAIT_CAP_MS}) and returns the newest entry
* with its generation either way, so the client can tell "fresh" from "stale"
* and fall back to the reply preview when nothing fresh arrived.
*
* Everything degrades silently: without the `llm` service, without a
* configured model, or on any stream failure no summary is stored and the
* client falls back. A second `turn/end` that arrives while a summary is still
* being generated is never dropped: it marks the session dirty and the engine
* reruns once with the newest reply.
*/
const LLM_SERVICE = "llm";
/** The source reply is capped before it leaves the host for the model. */
const SOURCE_CHAR_LIMIT = 4e3;
/**
* The built-in prompt when the user has not set one. Addressed to the user
* personally (the notification speaks to them), not a third-person digest.
*/
/**
* Built-in prompts per UI language (the summary follows the interface language
* automatically; a custom prompt always wins and controls language itself).
*/
const DEFAULT_SUMMARY_PROMPT_ZH = "把这段 AI 助手的回复改写成一句直接说给用户本人听的通知：用\"你\"称呼用户，一句话告诉他结果或需要他知道的事。不超过 20 个字，只输出这一句话；自然直接，禁止客观转述，不加前缀、引号或解释。";
const DEFAULT_SUMMARY_PROMPT_EN = "Rewrite this AI assistant reply as one short sentence addressed directly to the user: the outcome and anything they should know. Under 15 words; output only that sentence, natural and direct — no third-person phrasing, prefixes, quotes, or explanations.";
const SUMMARY_MAX_TOKENS = 300;
/** Long-poll ceiling regardless of what the client asks for. */
const MAX_WAIT_CAP_MS = 8e3;
const POLL_INTERVAL_MS = 250;
/** LRU bound for stored summaries; the Map's insertion order is the recency order. */
const MAX_SUMMARIES = 200;
/** Latest text-bearing assistant message of the session; `''` when none. */
function lastAssistantText(session) {
	try {
		const messages = session.deriveMessages();
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index];
			if (message.role !== "assistant") continue;
			const text = message.content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("");
			if (text.trim() !== "") return text;
		}
	} catch {}
	return "";
}
async function summarize(llm, model, source, system) {
	const stream = llm.stream({
		provider: model.provider,
		model: model.model,
		messages: [{
			role: "user",
			content: [{
				type: "text",
				text: source.slice(0, SOURCE_CHAR_LIMIT)
			}]
		}],
		system,
		maxTokens: SUMMARY_MAX_TOKENS
	});
	let text = "";
	for await (const chunk of stream) if (chunk.type === "text-delta" && typeof chunk.text === "string") text += chunk.text;
	else if (chunk.type === "finish" && chunk.reason !== void 0 && (chunk.reason.kind === "error" || chunk.reason.kind === "aborted")) throw new Error(chunk.reason.failure?.message ?? "summary stream failed");
	return text.trim();
}
/** Resolve the effective prompt: the user's custom one wins over the built-in. */
function effectivePrompt(config, language) {
	const builtIn = language === "en" ? DEFAULT_SUMMARY_PROMPT_EN : DEFAULT_SUMMARY_PROMPT_ZH;
	return config.summaryPrompt ?? builtIn;
}
var SummaryEngine = class {
	#ctx;
	#configRef;
	#now;
	#summaries = /* @__PURE__ */ new Map();
	#generations = /* @__PURE__ */ new Map();
	#inFlight = /* @__PURE__ */ new Set();
	#dirty = /* @__PURE__ */ new Set();
	#language = "zh";
	constructor(ctx, configRef, now = Date.now) {
		this.#ctx = ctx;
		this.#configRef = configRef;
		this.#now = now;
		this.#install();
	}
	/** The UI language summaries should be written in (defaults to Chinese). */
	setLocale(language) {
		this.#language = language === "en" ? "en" : "zh";
	}
	#readConfig() {
		if (this.#configRef === void 0) return DEFAULT_CONFIG;
		try {
			return normalizeConfig(this.#configRef.get());
		} catch {
			return DEFAULT_CONFIG;
		}
	}
	#install() {
		this.#ctx.on("session/event", (...args) => {
			const session = args[0];
			const event = args[1];
			if (session === void 0 || typeof session.id !== "string" || typeof session.deriveMessages !== "function") return;
			if (event === void 0 || event.type !== "turn/end") return;
			this.#onTurnEnd(session);
		});
	}
	#onTurnEnd(session) {
		const config = this.#readConfig();
		if (config.bodyMode !== "llm-summary" || config.summaryModel === void 0) return;
		const sessionId = session.id;
		if (this.#inFlight.has(sessionId)) {
			this.#dirty.add(sessionId);
			return;
		}
		this.#run(session);
	}
	async #run(session) {
		const sessionId = session.id;
		this.#inFlight.add(sessionId);
		try {
			do {
				this.#dirty.delete(sessionId);
				const source = lastAssistantText(session);
				if (source === "") return;
				const llm = this.#ctx.get(LLM_SERVICE);
				if (llm === void 0 || typeof llm.stream !== "function") return;
				const config = this.#readConfig();
				if (config.summaryModel === void 0) return;
				const text = await summarize(llm, config.summaryModel, source, effectivePrompt(config, this.#language));
				if (text !== "") this.#store(sessionId, text);
			} while (this.#dirty.has(sessionId));
		} catch {} finally {
			this.#inFlight.delete(sessionId);
		}
	}
	#store(sessionId, text) {
		const generation = (this.#generations.get(sessionId) ?? 0) + 1;
		const entry = {
			sessionId,
			text,
			at: this.#now(),
			generation
		};
		this.#summaries.set(sessionId, entry);
		this.#generations.set(sessionId, generation);
		while (this.#summaries.size > MAX_SUMMARIES) {
			const oldest = this.#summaries.keys().next().value;
			if (oldest === void 0 || oldest === sessionId) break;
			this.#summaries.delete(oldest);
		}
	}
	/**
	* Return the session's newest summary once its generation reaches
	* `minGeneration`, long-polling up to `maxWaitMs` (capped). On timeout the
	* newest known entry is returned with its own generation, so the client can
	* tell "fresh" from "stale" and fall back.
	*/
	async getSummary(sessionId, minGeneration, maxWaitMs) {
		const deadline = this.#now() + Math.min(Math.max(maxWaitMs, 0), MAX_WAIT_CAP_MS);
		for (;;) {
			const entry = this.#summaries.get(sessionId);
			const generation = this.#generations.get(sessionId) ?? 0;
			if (entry !== void 0 && generation >= minGeneration) return entry;
			if (this.#now() >= deadline) return entry ?? {
				sessionId,
				text: "",
				at: 0,
				generation
			};
			await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
		}
	}
};
// src/index.ts
/**
* Host half of the notifier bundle: the Config schema serves the settings
* namespace, and the summary engine produces AI summaries for the client on
* `turn/end`. The Client module owns every notification behavior.
*/
function apply(ctx, config) {
	const engine = new SummaryEngine(ctx, config);
	provideNotifierState(ctx, {
		getSummary: (sessionId, minGeneration, maxWaitMs) => engine.getSummary(sessionId, minGeneration, maxWaitMs),
		setLocale: (language) => {
			engine.setLocale(language === "en" ? "en" : "zh");
			return Promise.resolve({ language: language === "en" ? "en" : "zh" });
		}
	});
}
export { Config, apply };
