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
/** Retain visible replies per (session, turn) with a short TTL. Generation runs on demand for an exact turn. */
const SOURCE_CHAR_LIMIT = 4e3;
const MAX_SESSIONS = 200;
const MAX_WAIT_MS = 6e3;
const SOURCE_TTL_MS = 6e4;
const SUMMARY_MAX_TOKENS = 300;
function enabled(config) {
	return config.enabled && config.bodyMode === "llm-summary" && config.summaryModel !== void 0 && (config.events.completed || config.events.failed);
}
function matches(reply, config) {
	return enabled(config) && (reply.kind === void 0 || config.events[reply.kind]) && config.summaryModel.provider === reply.model.provider && config.summaryModel.model === reply.model.model && config.summaryPrompt === reply.prompt;
}
async function summarize(llm, reply, language, signal) {
	const stream = llm.stream({
		...reply.model,
		messages: [{
			role: "user",
			content: [{
				type: "text",
				text: reply.source
			}]
		}],
		system: reply.prompt ?? (language === "en" ? "Rewrite this AI assistant reply as one short sentence addressed directly to the user: the outcome and anything they should know. Under 15 words; output only that sentence, natural and direct — no third-person phrasing, prefixes, quotes, or explanations." : "把这段 AI 助手的回复改写成一句直接说给用户本人听的通知：用\"你\"称呼用户，一句话告诉他结果或需要他知道的事。不超过 20 个字，只输出这一句话；自然直接，禁止客观转述，不加前缀、引号或解释。"),
		maxTokens: SUMMARY_MAX_TOKENS,
		signal
	});
	let text = "";
	for await (const chunk of stream) {
		if (signal.aborted) return "";
		if (chunk.type === "text-delta" && typeof chunk.text === "string") text += chunk.text;
		if (chunk.type === "finish" && (chunk.reason?.kind === "error" || chunk.reason?.kind === "aborted")) return "";
	}
	return text.trim();
}
var SummaryEngine = class {
	#ctx;
	#configRef;
	#replies = /* @__PURE__ */ new Map();
	#language = "zh";
	constructor(ctx, configRef) {
		this.#ctx = ctx;
		this.#configRef = configRef;
		ctx.on("session/event", (session, event) => {
			const id = session?.id;
			if (typeof id === "string" && event) this.#observe(id, event);
		});
		ctx.on("loader/volatile-update", () => {
			const config = this.#config();
			for (const [id, reply] of this.#replies) if (!matches(reply, config)) this.#forget(id);
		});
		ctx.effect?.(() => () => {
			for (const id of this.#replies.keys()) this.#forget(id);
		}, "dsh-lite-notify: discard pending summaries");
	}
	setLocale(language) {
		this.#language = language;
	}
	#config() {
		try {
			return normalizeConfig(this.#configRef?.get());
		} catch {
			return DEFAULT_CONFIG;
		}
	}
	#forget(id) {
		const reply = this.#replies.get(id);
		if (!reply) return;
		this.#replies.delete(id);
		clearTimeout(reply.expiry);
		reply.controller?.abort();
		reply.source = "";
	}
	#forgetSession(sessionId) {
		const prefix = `${sessionId}\n`;
		for (const key of [...this.#replies.keys()]) if (key.startsWith(prefix)) this.#forget(key);
	}
	#observe(id, event) {
		if (event.type === "turn/start") return;
		if (event.type !== "assistant/message" && event.type !== "turn/end") return;
		const turn = event.data?.turn;
		const config = this.#config();
		if (turn === void 0 || !Number.isSafeInteger(turn) || turn <= 0) return;
		if (!enabled(config)) return this.#forgetSession(id);
		const key = `${id}\n${turn}`;
		const previous = this.#replies.get(key);
		if (event.type === "assistant/message") {
			const content = event.data?.message?.content;
			if (!Array.isArray(content)) return;
			const source = content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("").trim().slice(0, SOURCE_CHAR_LIMIT);
			if (!source && previous !== void 0) return;
			this.#forget(key);
			if (!source) return;
			this.#replies.set(key, {
				turn,
				source,
				model: config.summaryModel,
				prompt: config.summaryPrompt
			});
			if (this.#replies.size > MAX_SESSIONS) this.#forget(this.#replies.keys().next().value);
			return;
		}
		const kind = event.data?.reason?.kind === "error" ? "failed" : "completed";
		if (previous === void 0 || !config.events[kind] || !matches(previous, config)) return this.#forget(key);
		previous.kind = kind;
		clearTimeout(previous.expiry);
		previous.expiry = setTimeout(() => {
			if (this.#replies.get(key) === previous) this.#forget(key);
		}, SOURCE_TTL_MS);
		previous.expiry.unref();
	}
	/** Cache hits return immediately. A zero budget is a read-only lookup. */
	async getSummary(sessionId, turn, maxWaitMs) {
		const empty = {
			sessionId,
			turn,
			text: "",
			at: 0
		};
		const reply = this.#replies.get(`${sessionId}\n${turn}`);
		if (!reply || reply.turn !== turn || !reply.kind || !matches(reply, this.#config())) return empty;
		if (reply.result) return reply.result;
		if (!Number.isFinite(maxWaitMs) || maxWaitMs <= 0) return empty;
		if (!reply.work) reply.work = this.#generate(sessionId, reply, empty, Math.min(MAX_WAIT_MS, maxWaitMs));
		return reply.work;
	}
	async #generate(sessionId, reply, empty, budget) {
		const controller = new AbortController();
		reply.controller = controller;
		const timeout = setTimeout(() => controller.abort(), budget);
		const aborted = new Promise((resolve) => {
			controller.signal.addEventListener("abort", () => resolve(""), { once: true });
		});
		try {
			const llm = this.#ctx.get("llm");
			if (!llm || typeof llm.stream !== "function") return empty;
			const task = summarize(llm, reply, this.#language, controller.signal);
			const text = await Promise.race([task, aborted]);
			if (!text || controller.signal.aborted || this.#replies.get(`${sessionId}\n${reply.turn}`) !== reply || !matches(reply, this.#config())) return empty;
			reply.result = {
				sessionId,
				turn: reply.turn,
				text,
				at: Date.now()
			};
			reply.source = "";
			return reply.result;
		} catch {
			return empty;
		} finally {
			clearTimeout(timeout);
			if (!reply.result) reply.work = void 0;
			if (reply.result) reply.source = "";
			reply.controller = void 0;
		}
	}
};
// src/index.ts
/**
* Host half of the notifier bundle: the Config schema serves the settings
* namespace. The client asks for a particular turn only when ready to notify.
*/
function apply(ctx, config) {
	const engine = new SummaryEngine(ctx, config);
	provideNotifierState(ctx, {
		getSummary: (sessionId, turn, maxWaitMs) => engine.getSummary(sessionId, turn, maxWaitMs),
		setLocale: (language) => {
			const selected = language === "en" ? "en" : "zh";
			engine.setLocale(selected);
			return Promise.resolve(selected);
		}
	});
}
export { Config, apply };
