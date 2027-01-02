window.__ModuleLoader__.load({
	id: "dsh-lite-notify",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/client/audio.ts
		/** Rising fifth pair for "done"; double beep for "needs you". */
		function chimeNotes(kind) {
			if (kind === "done") return [{
				frequency: 660,
				startOffsetMs: 0,
				durationMs: 220,
				type: "sine",
				gain: .5
			}, {
				frequency: 990,
				startOffsetMs: 140,
				durationMs: 320,
				type: "sine",
				gain: .5
			}];
			return [{
				frequency: 440,
				startOffsetMs: 0,
				durationMs: 120,
				type: "triangle",
				gain: .55
			}, {
				frequency: 440,
				startOffsetMs: 200,
				durationMs: 160,
				type: "triangle",
				gain: .55
			}];
		}
		let sharedContext;
		function context() {
			if (sharedContext !== void 0) return sharedContext;
			const holder = globalThis;
			if (typeof holder.AudioContext !== "function") return void 0;
			try {
				sharedContext = new holder.AudioContext();
			} catch {
				return;
			}
			return sharedContext;
		}
		function scheduleNote(audio, note, volume) {
			const start = audio.currentTime + note.startOffsetMs / 1e3;
			const end = start + note.durationMs / 1e3;
			const oscillator = audio.createOscillator();
			const gain = audio.createGain();
			oscillator.type = note.type;
			oscillator.frequency.setValueAtTime(note.frequency, start);
			gain.gain.setValueAtTime(0, start);
			gain.gain.linearRampToValueAtTime(note.gain * volume, start + .012);
			gain.gain.exponentialRampToValueAtTime(1e-4, end);
			oscillator.connect(gain);
			gain.connect(audio.destination);
			oscillator.start(start);
			oscillator.stop(end + .05);
		}
		/**
		* Play one chime. Returns false when there is no audio device API (tests,
		* headless hosts) or the context could not start; the caller treats sound as
		* best-effort and never lets a chime failure affect the notification.
		*/
		function playChime(kind, volume = .35) {
			const audio = context();
			if (audio === void 0) return false;
			if (audio.state === "suspended") {
				audio.resume().catch(() => {});
				return false;
			}
			for (const note of chimeNotes(kind)) scheduleNote(audio, note, volume);
			return true;
		}
		// src/client/notify.ts
		/**
		* Delivery channels for one notifier event: the system notification (Web
		* Notification API, which the Desktop shell and every modern browser provide)
		* plus the chime choice. Clicking the notification focuses the window.
		*/
		const LABEL_KEYS = {
			completed: "eventCompleted",
			failed: "eventFailed",
			approval: "eventApproval",
			question: "eventNeedsYou",
			"plan-review": "eventNeedsYou",
			pending: "eventNeedsYou",
			test: "testTitle"
		};
		/** "Done" gets the rising chime; everything that needs the user gets the alert. */
		function chimeKindFor(kind) {
			return kind === "completed" ? "done" : "alert";
		}
		function notificationPermission() {
			if (typeof Notification === "undefined") return "unsupported";
			return Notification.permission;
		}
		async function requestNotificationPermission() {
			if (typeof Notification === "undefined") return "unsupported";
			try {
				return await Notification.requestPermission();
			} catch {
				return Notification.permission;
			}
		}
		/** One body line per fact, joined with `·`; an empty session title falls back. */
		function notificationBody(t, dispatch) {
			const parts = [dispatch.preview !== void 0 && dispatch.preview !== "" ? dispatch.preview : dispatch.title === "" ? t("untitled") : dispatch.title, dispatch.preview !== void 0 && dispatch.preview !== "" ? void 0 : dispatch.workspace].filter((part) => typeof part === "string" && part !== "");
			if (dispatch.waitingOthers !== void 0 && dispatch.waitingOthers > 0) parts.push(t("waitingOthers", { n: dispatch.waitingOthers }));
			return parts.join(" · ");
		}
		/** Resolve to the value, or `undefined` on timeout/error. */
		function withTimeout(promise, ms) {
			return new Promise((resolve) => {
				const timer = setTimeout(() => resolve(void 0), ms);
				promise.then((value) => {
					clearTimeout(timer);
					resolve(value);
				}, () => {
					clearTimeout(timer);
					resolve(void 0);
				});
			});
		}
		/** Post one system notification; reports whether it actually went out. */
		function postNotification(t, labelKey, body, onClick) {
			if (typeof Notification === "undefined" || Notification.permission !== "granted") return false;
			try {
				const notification = new Notification(t(labelKey), {
					body,
					tag: "dsh-lite-notify"
				});
				notification.onclick = () => {
					notification.close();
					onClick?.();
					try {
						window.focus();
					} catch {}
				};
				return true;
			} catch {
				return false;
			}
		}
		/** Best-effort system notification for a real notifier event. */
		function showNotification(t, dispatch, navigate) {
			const labelKey = LABEL_KEYS[dispatch.kind] ?? "eventNeedsYou";
			const onClick = dispatch.kind === "test" ? void 0 : () => {
				navigate?.(dispatch.sessionId);
			};
			postNotification(t, labelKey, notificationBody(t, dispatch), onClick);
		}
		/** Settings-page test: exercises chime and notification regardless of gates. */
		function sendTest(t) {
			const chime = playChime("done");
			return {
				notification: postNotification(t, "testTitle", t("testBody")),
				chime
			};
		}
		/** Settings-page preview of the alert tone used by waiting-for-you events. */
		function previewAlertChime() {
			return playChime("alert");
		}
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
		// src/client/settings-scope.ts
		/**
		* Present one `configForms` entry as the settings scope the components consume.
		*
		* The host hands the stored section through undecoded (the patch row declares
		* no schema fields on purpose), so `normalizeConfig` runs here, keeping the
		* single lenient decoder. A namespace the platform has not answered yet keeps
		* `value` undefined, which makes every control render from defaults without
		* writing anything. The decoded snapshot is cached against the platform
		* snapshot it came from so `useSyncExternalStore` sees a stable reference.
		*/
		/** The profile row id this bundle inserts; also the settings namespace. */
		const SETTINGS_NS = "lite-notify";
		/** Controls stay disabled until the host serves the namespace with a revision. */
		function settingsEditable(snapshot) {
			return snapshot.status === "ready" && snapshot.revision !== void 0 && snapshot.writable;
		}
		function notifierSettings(form) {
			let source;
			let decoded;
			const snapshot = () => {
				const next = form.getSnapshot();
				if (decoded === void 0 || next !== source) {
					source = next;
					decoded = {
						status: next.status,
						value: next.value === void 0 ? void 0 : normalizeConfig(next.value),
						revision: next.revision,
						writable: next.writable
					};
				}
				return decoded;
			};
			return {
				getSnapshot: snapshot,
				subscribe: (listener) => form.subscribe(listener),
				mutate: (ops, expectedRevision) => form.mutate(ops, expectedRevision)
			};
		}
		// src/client/settings.tsx
		/** Plugin-row settings page: event switches, condition, and channel controls. */
		function Styles() {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
.dsh-lite-notify-section { display: grid; gap: 12px; max-width: 560px; }
.dsh-lite-notify-intro { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-lite-notify-group { display: grid; gap: 6px; }
.dsh-lite-notify-group > h4 { margin: 0; font-size: 12px; font-weight: 600; line-height: 18px; color: var(--dsw-alias-label-primary); }
.dsh-lite-notify-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; }
.dsh-lite-notify-row > span { color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; }
.dsh-lite-notify-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.dsh-lite-notify-hint[role="alert"] { color: var(--dsw-alias-state-error-primary); }
.dsh-lite-notify-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dsh-lite-notify-button { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: 26px; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 4px; font-size: 12px; line-height: 18px; background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; }
.dsh-lite-notify-button:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
.dsh-lite-notify-button:disabled { opacity: .45; cursor: not-allowed; }
.dsh-lite-notify-button[data-variant="primary"] { border-color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
.dsh-lite-notify-button[aria-pressed="true"] { border-color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); font-weight: 600; }
.dsh-lite-notify-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-lite-notify-select {
  box-sizing: border-box; max-width: 100%; height: 28px; padding: 0 7px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 4px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  font-size: 12px; line-height: 20px; cursor: pointer;
}
.dsh-lite-notify-select:disabled { opacity: .45; cursor: not-allowed; }
.dsh-lite-notify-select:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-lite-notify-textarea {
  box-sizing: border-box; width: 100%; min-height: 72px; padding: 6px 8px; resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 4px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  font-size: 12px; line-height: 18px; font-family: inherit;
}
.dsh-lite-notify-textarea::placeholder { color: var(--dsw-alias-label-secondary); }
.dsh-lite-notify-textarea:disabled { opacity: .45; cursor: not-allowed; }
.dsh-lite-notify-textarea:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-lite-notify-switch { position: relative; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px; background: var(--dsw-alias-border-l1); cursor: pointer; }
.dsh-lite-notify-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }
.dsh-lite-notify-switch > span { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-bg-overlay); }
.dsh-lite-notify-switch[aria-checked="true"] > span { transform: translateX(16px); }
.dsh-lite-notify-switch:disabled { opacity: .45; cursor: not-allowed; }
.dsh-lite-notify-tag { display: inline-flex; align-items: center; border-radius: 4px; padding: 1px 6px; font-size: 11px; line-height: 17px; white-space: nowrap; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.dsh-lite-notify-tag[data-tone="success"] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); color: var(--dsw-alias-state-success-primary); }
.dsh-lite-notify-tag[data-tone="warning"] { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); color: var(--dsw-alias-state-warn-primary); }
` });
		}
		function Switch({ checked, disabled, label, onChange }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				role: "switch",
				className: "dsh-lite-notify-switch",
				"aria-checked": checked,
				"aria-label": label,
				disabled,
				onClick: () => {
					if (!disabled) onChange(!checked);
				},
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { "aria-hidden": "true" })
			});
		}
		function Row({ label, children }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsh-lite-notify-row",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: label }), children]
			});
		}
		const FALLBACK_CONFIG = {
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
		function SettingsSection(props) {
			const { settings, notifier, modelCatalog, t } = props;
			const snapshot = (0, react.useSyncExternalStore)(settings.subscribe, settings.getSnapshot);
			const config = snapshot.value ?? FALLBACK_CONFIG;
			const [permission, setPermission] = (0, react.useState)(notifier.permission);
			const [error, setError] = (0, react.useState)();
			const [testReport, setTestReport] = (0, react.useState)();
			const [catalog, setCatalog] = (0, react.useState)();
			const [promptDraft, setPromptDraft] = (0, react.useState)("");
			(0, react.useEffect)(() => {
				const refresh = () => {
					setPermission(notifier.permission());
				};
				document.addEventListener("visibilitychange", refresh);
				window.addEventListener("focus", refresh);
				return () => {
					document.removeEventListener("visibilitychange", refresh);
					window.removeEventListener("focus", refresh);
				};
			}, [notifier]);
			(0, react.useEffect)(() => {
				if (modelCatalog === void 0) return;
				let cancelled = false;
				modelCatalog().then((result) => {
					if (!cancelled) setCatalog(result);
				}, () => {
					if (!cancelled) setCatalog(void 0);
				});
				return () => {
					cancelled = true;
				};
			}, [modelCatalog]);
			const modelRoutes = (0, react.useMemo)(() => {
				const routes = [];
				for (const group of catalog?.groups ?? []) for (const model of group.models) routes.push({
					route: {
						provider: group.id,
						model: model.id
					},
					label: `${group.name} / ${model.name}`
				});
				return routes;
			}, [catalog]);
			(0, react.useEffect)(() => {
				setPromptDraft(config.summaryPrompt ?? "");
			}, [config.summaryPrompt]);
			const controlsDisabled = !settingsEditable(snapshot);
			const write = (path, value) => {
				settings.mutate([{
					op: "set",
					path,
					value
				}]).then((accepted) => {
					setError(accepted ? void 0 : t("writeFailed"));
				}, () => {
					setError(t("writeFailed"));
				});
			};
			const eventRows = [
				{
					key: "approval",
					label: t("eventApproval")
				},
				{
					key: "question",
					label: t("eventQuestion")
				},
				{
					key: "completed",
					label: t("eventCompleted")
				},
				{
					key: "failed",
					label: t("eventFailed")
				}
			];
			const conditions = [{
				value: "unfocused",
				label: t("conditionUnfocused")
			}, {
				value: "always",
				label: t("conditionAlways")
			}];
			const bodyModes = [
				{
					value: "session-name",
					label: t("bodyModeSessionName")
				},
				{
					value: "reply-preview",
					label: t("bodyModeReplyPreview")
				},
				{
					value: "llm-summary",
					label: t("bodyModeLlmSummary")
				}
			];
			const promptPresets = [{
				label: t("presetDefault"),
				text: t("presetDefaultText")
			}, {
				label: t("presetEnglish"),
				text: t("presetEnglishText")
			}];
			const requestAccess = async () => {
				await notifier.requestPermission();
				setPermission(notifier.permission());
			};
			const runTest = () => {
				const report = notifier.test();
				setTestReport([report.notification ? t("testNotificationSent") : t("testNotificationSkipped"), report.chime ? t("testChimePlayed") : t("testChimeBlocked")].join("；"));
			};
			const runAlertPreview = () => {
				setTestReport(notifier.previewAlert() ? t("testChimePlayed") : t("testChimeBlocked"));
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsh-lite-notify-section",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Styles, {}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dsh-lite-notify-intro",
						children: t("intro")
					}),
					error !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dsh-lite-notify-hint",
						role: "alert",
						children: error
					}) : void 0,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsh-lite-notify-group",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("sectionEvents") }), eventRows.map((row) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Row, {
							label: row.label,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Switch, {
								checked: config.events[row.key],
								disabled: controlsDisabled,
								label: row.label,
								onChange: (checked) => write(["events", row.key], checked)
							})
						}, row.key))]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsh-lite-notify-group",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("sectionBehavior") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Row, {
								label: t("master"),
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Switch, {
									checked: config.enabled,
									disabled: controlsDisabled,
									label: t("master"),
									onChange: (checked) => write(["enabled"], checked)
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Row, {
								label: t("conditionLabel"),
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dsh-lite-notify-actions",
									children: conditions.map((condition) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dsh-lite-notify-button",
										"aria-pressed": config.condition === condition.value,
										disabled: controlsDisabled,
										onClick: () => write(["condition"], condition.value),
										children: condition.label
									}, condition.value))
								})
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsh-lite-notify-group",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("sectionBody") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Row, {
								label: t("bodyModeLabel"),
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dsh-lite-notify-actions",
									children: bodyModes.map((mode) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dsh-lite-notify-button",
										"aria-pressed": config.bodyMode === mode.value,
										disabled: controlsDisabled,
										onClick: () => write(["bodyMode"], mode.value),
										children: mode.label
									}, mode.value))
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dsh-lite-notify-hint",
								children: t("bodyModeHint")
							}),
							config.bodyMode === "llm-summary" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Row, {
								label: t("summaryModelLabel"),
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
									className: "dsh-lite-notify-select",
									disabled: controlsDisabled || modelRoutes.length === 0,
									"aria-label": t("summaryModelLabel"),
									value: config.summaryModel === void 0 ? "" : `${config.summaryModel.provider}\u0000${config.summaryModel.model}`,
									onChange: (event) => {
										const [provider, model] = event.target.value.split("\0");
										if (provider !== void 0 && model !== void 0 && provider !== "" && model !== "") write(["summaryModel"], {
											provider,
											model
										});
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "",
										children: t("summaryModelPlaceholder")
									}), modelRoutes.map((entry) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: `${entry.route.provider}\u0000${entry.route.model}`,
										children: entry.label
									}, `${entry.route.provider}\u0000${entry.route.model}`))]
								})
							}) : void 0,
							config.bodyMode === "llm-summary" ? modelRoutes.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dsh-lite-notify-hint",
								children: t("summaryModelUnavailable")
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dsh-lite-notify-hint",
								children: t("summaryModelHint")
							}) : void 0,
							config.bodyMode === "llm-summary" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
									className: "dsh-lite-notify-textarea",
									rows: 3,
									disabled: controlsDisabled,
									"aria-label": t("summaryPromptLabel"),
									placeholder: t("summaryPromptPlaceholder"),
									value: promptDraft,
									onChange: (event) => setPromptDraft(event.target.value),
									onBlur: () => {
										if (promptDraft !== (config.summaryPrompt ?? "")) write(["summaryPrompt"], promptDraft);
									}
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dsh-lite-notify-actions",
									children: promptPresets.map((preset) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dsh-lite-notify-button",
										disabled: controlsDisabled,
										onClick: () => {
											setPromptDraft(preset.text);
											write(["summaryPrompt"], preset.text);
										},
										children: preset.label
									}, preset.label))
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "dsh-lite-notify-hint",
									children: t("summaryPromptHint")
								})
							] }) : void 0
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsh-lite-notify-group",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("sectionChannels") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Row, {
								label: t("notificationLabel"),
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: "dsh-lite-notify-actions",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: "dsh-lite-notify-tag",
										"data-tone": permission === "granted" ? "success" : permission === "denied" ? "warning" : void 0,
										children: t(permission === "granted" ? "permissionGranted" : permission === "denied" ? "permissionDenied" : permission === "unsupported" ? "permissionUnsupported" : "permissionDefault")
									}), permission === "default" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dsh-lite-notify-button",
										"data-variant": "primary",
										onClick: () => {
											requestAccess();
										},
										children: t("permissionButton")
									}) : void 0]
								})
							}),
							permission === "denied" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dsh-lite-notify-hint",
								children: t("permissionHint")
							}) : void 0,
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Row, {
								label: t("sound"),
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Switch, {
									checked: config.sound,
									disabled: controlsDisabled,
									label: t("sound"),
									onChange: (checked) => write(["sound"], checked)
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Row, {
								label: t("titleFlash"),
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Switch, {
									checked: config.titleFlash,
									disabled: controlsDisabled,
									label: t("titleFlash"),
									onChange: (checked) => write(["titleFlash"], checked)
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dsh-lite-notify-actions",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dsh-lite-notify-button",
									onClick: runTest,
									children: t("testButton")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dsh-lite-notify-button",
									onClick: runAlertPreview,
									children: t("testAlertButton")
								})]
							}),
							testReport !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dsh-lite-notify-hint",
								role: "status",
								children: testReport
							}) : void 0,
							snapshot.status === "loading" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dsh-lite-notify-hint",
								children: t("settingsLoading")
							}) : void 0,
							snapshot.status === "unavailable" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dsh-lite-notify-hint",
								role: "alert",
								children: t("settingsUnavailable")
							}) : void 0,
							snapshot.status === "ready" && !snapshot.writable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dsh-lite-notify-hint",
								children: t("readonly")
							}) : void 0
						]
					})
				]
			});
		}
		// src/client/title.ts
		function documentTitleEnv(doc) {
			return {
				get title() {
					return doc.title;
				},
				set title(value) {
					doc.title = value;
				},
				interval(callback, ms) {
					const view = doc.defaultView;
					if (view === null) return () => {};
					const handle = view.setInterval(callback, ms);
					return () => {
						view.clearInterval(handle);
					};
				}
			};
		}
		const FLASH_INTERVAL_MS = 1e3;
		var TitleFlashManager = class {
			#env;
			#active = false;
			#count = 0;
			#base;
			#lastWritten;
			#stopInterval;
			#showBell = false;
			constructor(env) {
				this.#env = env;
			}
			update(active, count) {
				if (active === this.#active && count === this.#count) return;
				if (!active) {
					this.#stop();
					return;
				}
				this.#active = true;
				this.#count = count;
				this.#showBell = false;
				if (this.#stopInterval === void 0) this.#stopInterval = this.#env.interval(() => this.#tick(), FLASH_INTERVAL_MS);
				this.#tick();
			}
			dispose() {
				this.#stop();
			}
			#stop() {
				this.#stopInterval?.();
				this.#stopInterval = void 0;
				if (this.#active && this.#lastWritten !== void 0 && this.#env.title === this.#lastWritten) this.#env.title = this.#base ?? this.#lastWritten;
				this.#active = false;
				this.#count = 0;
				this.#base = void 0;
				this.#lastWritten = void 0;
				this.#showBell = false;
			}
			#tick() {
				if (!this.#active) return;
				const current = this.#env.title;
				let rebased = false;
				if (current !== this.#lastWritten && current !== this.#base) {
					this.#base = current;
					rebased = true;
				}
				this.#showBell = rebased ? true : !this.#showBell;
				const written = this.#showBell ? this.flashTitle() : this.#base ?? "";
				this.#env.title = written;
				this.#lastWritten = written;
			}
			flashTitle() {
				return `🔔 ${this.#count} · ${this.#base ?? ""}`;
			}
		};
		/** No-document guard so the module stays importable under node:test. */
		function createTitleChannel() {
			if (typeof document === "undefined") return {
				update: () => {},
				dispose: () => {}
			};
			return new TitleFlashManager(documentTitleEnv(document));
		}
		// src/client/contribution.ts
		const sessionIdSchema = { parse: (value) => typeof value === "string" ? value : "" };
		const stringSessionId = {
			mode: "strict",
			typeSymbol: "dsh-lite-notify#SessionId",
			create: () => sessionIdSchema
		};
		const numberSchema = { parse: (value) => typeof value === "number" && Number.isFinite(value) ? value : 0 };
		function numberCodec(name) {
			return {
				mode: "strict",
				typeSymbol: `dsh-lite-notify#${name}`,
				create: () => numberSchema
			};
		}
		const identitySchema = { parse: (value) => value };
		const languageSchema = { parse: (value) => typeof value === "string" ? value : "zh" };
		/** Mirrors the Host result codec's `mode` and `typeSymbol`; wire value stays pure JSON. */
		function strictResult(name) {
			return {
				mode: "strict",
				typeSymbol: `dsh-lite-notify#${name}`,
				create: () => identitySchema,
				decode: (value) => value
			};
		}
		/** Must mirror `src/host/typert.ts`: the wire endpoint is `<namespace>/<method>`. */
		const CONTRIBUTION = {
			package: "dsh-lite-notify",
			descriptors: [{
				id: "dsh-lite-notify#notifierState/getSummary",
				service: "notifierState",
				namespace: "notifierState",
				method: "getSummary",
				invocation: { kind: "direct" },
				parameters: [
					{
						name: "sessionId",
						wire: "sessionId",
						source: "json",
						codec: stringSessionId
					},
					{
						name: "turn",
						wire: "turn",
						source: "json",
						codec: numberCodec("Turn")
					},
					{
						name: "maxWaitMs",
						wire: "maxWaitMs",
						source: "json",
						codec: numberCodec("MaxWaitMs")
					}
				],
				result: strictResult("SummaryEntry")
			}, {
				id: "dsh-lite-notify#notifierState/setLocale",
				service: "notifierState",
				namespace: "notifierState",
				method: "setLocale",
				invocation: { kind: "direct" },
				parameters: [{
					name: "language",
					wire: "language",
					source: "json",
					codec: {
						mode: "strict",
						typeSymbol: "dsh-lite-notify#Language",
						create: () => languageSchema
					}
				}],
				result: strictResult("Language")
			}]
		};
		// src/client/remote.ts
		/**
		* Reading a remote namespace off the client context.
		*
		* A mounted remote namespace is a Cordis service keyed `remote:<namespace>`.
		* Plain `ctx.get('remote:<ns>')` is the inject-free accessor: it returns
		* `undefined` while the namespace is absent instead of throwing for a missing
		* inject declaration. That matters for `remote:notifierState`, which this
		* plugin contributes itself via `remote.$mount()` after the client fiber starts.
		*/
		function remoteService(ctx, name) {
			try {
				const service = ctx.get(name);
				return service === void 0 ? void 0 : service;
			} catch {
				return;
			}
		}
		// src/client/diff.ts
		const EMPTY_FACTS = {
			unread: false,
			failed: false,
			pendingKey: void 0,
			pendingKind: void 0
		};
		/** Delivery priority: waiting-for-you beats done. Higher wins. */
		const PRIORITY = {
			completed: 0,
			approval: 1,
			failed: 1,
			question: 1,
			"plan-review": 1,
			pending: 1
		};
		const KIND_BY_INTERACTION = {
			approval: "approval",
			question: "question",
			"plan-review": "plan-review"
		};
		/** Map a pending interaction's domain kind to a notifier event kind. */
		function eventKindOfInteraction(kind) {
			if (kind !== void 0) {
				const mapped = KIND_BY_INTERACTION[kind];
				if (mapped !== void 0) return mapped;
			}
			return "pending";
		}
		/** Collapse the status table into the facts the diff rules compare. */
		function factsOf(snapshot, records) {
			const facts = /* @__PURE__ */ new Map();
			for (const [sessionId, status] of snapshot) facts.set(sessionId, {
				completedTurn: records?.[sessionId]?.completedTurn,
				unread: status.completionUnread,
				failed: status.completionFailed,
				pendingKey: status.pendingInteraction?.key,
				pendingKind: status.pendingInteraction?.kind
			});
			return facts;
		}
		/**
		* Compare the previous facts against the next and return the events to queue.
		* With `baseline` the only events are pending interactions that are already
		* waiting when the notifier connects (approval requests survive page reloads).
		*/
		function diffFacts(previous, next, options) {
			const events = [];
			for (const [sessionId, facts] of next) {
				const before = previous.get(sessionId) ?? EMPTY_FACTS;
				if (facts.pendingKey !== void 0 && (facts.pendingKey !== before.pendingKey || facts.pendingKind !== before.pendingKind)) events.push({
					kind: eventKindOfInteraction(facts.pendingKind),
					sessionId
				});
				if (options.baseline) continue;
				const advanced = facts.completedTurn !== void 0 && before.completedTurn !== void 0 && facts.completedTurn > before.completedTurn;
				if (facts.unread && (!before.unread || advanced)) events.push({
					kind: facts.failed ? "failed" : "completed",
					sessionId
				});
				else if (facts.failed && !before.failed) events.push({
					kind: "failed",
					sessionId
				});
			}
			return events;
		}
		/** Per-session quiet window between waiting-for-you notifications. */
		const WAITING_COOLDOWN_MS = 6e4;
		function basenameOf(cwd) {
			const trimmed = cwd.replace(/\/+$/, "");
			const index = trimmed.lastIndexOf("/");
			return index === -1 ? trimmed : trimmed.slice(index + 1);
		}
		var NotifierStore = class {
			#deps;
			#previous = /* @__PURE__ */ new Map();
			#completions = /* @__PURE__ */ new Map();
			#waiting = /* @__PURE__ */ new Map();
			#goalActivation = /* @__PURE__ */ new Map();
			#goalReads = /* @__PURE__ */ new Set();
			#attention;
			#cancelFlush;
			#cancelReminder;
			#disposers = [];
			#done = false;
			constructor(deps) {
				this.#deps = deps;
			}
			start() {
				const { status, settings, env, sessions, goals } = this.#deps;
				this.#disposers = [
					status.subscribe(() => {
						this.onStatus(false);
					}),
					sessions.list.subscribe(() => {
						this.onList();
					}),
					settings.subscribe(() => {
						this.refresh();
					}),
					env.onFocusChange(() => {
						this.#onFocusChange();
					})
				];
				const reading = status.reading?.state;
				if (reading) this.#disposers.push(reading.subscribe(() => {
					this.onStatus(false);
				}));
				if (goals) this.#disposers.push(goals.subscribe((change) => {
					this.#onGoalChange(change);
				}));
				this.onStatus(true);
				return () => {
					this.dispose();
				};
			}
			refresh() {
				if (this.#done) return;
				const config = this.config();
				for (const [id, event] of this.#completions) if (!this.#canDeliver(config) || !this.enabledFor(config, event)) this.#completions.delete(id);
				if (this.#completions.size > 0) this.#scheduleFlush();
				if (this.#syncWaiting(config)) this.#scheduleFlush();
				this.#scheduleReminder();
				this.publishAttention();
			}
			dispose() {
				if (this.#done) return;
				this.#done = true;
				this.#cancelFlush?.();
				this.#cancelReminder?.();
				for (const dispose of this.#disposers) dispose();
				this.#disposers = [];
				this.#completions.clear();
				this.#waiting.clear();
				this.#goalActivation.clear();
				this.#goalReads.clear();
				this.#attention = void 0;
				this.#deps.channels.setAttention(false, 0);
			}
			config() {
				return this.#deps.settings.getSnapshot().value ?? DEFAULT_CONFIG;
			}
			#canDeliver(config) {
				return config.enabled && (config.condition === "always" || !this.#deps.env.viewVisible());
			}
			#facts() {
				const status = this.#deps.status;
				return factsOf(status.getSnapshot(), status.reading?.state?.getSnapshot().items);
			}
			#outline(sessionId) {
				return this.#outlineEntry(sessionId);
			}
			/** Find the outline entry for a specific turn, or the latest entry when turn is omitted. */
			#outlineEntry(sessionId, turn) {
				const list = this.#deps.sessions.list.getSnapshot().projectionsBySession?.[sessionId]?.values?.turnOutline;
				if (list === void 0 || turn === void 0) return turn === void 0 ? list?.at(-1) : void 0;
				for (let i = list.length - 1; i >= 0; i -= 1) if (list[i]?.turn === turn) return list[i];
			}
			#turn(sessionId, facts) {
				if (facts.completedTurn !== void 0) {
					const turn = facts.completedTurn;
					return Number.isSafeInteger(turn) && turn > 0 ? turn : void 0;
				}
				const last = this.#outline(sessionId);
				const turn = last?.turn;
				return typeof last?.response === "string" && last.response.trim() !== "" && turn !== void 0 && Number.isSafeInteger(turn) && turn > 0 ? turn : void 0;
			}
			onStatus(baseline) {
				if (this.#done) return;
				const next = this.#facts();
				const events = diffFacts(this.#previous, next, { baseline });
				this.#previous = next;
				const config = this.config();
				const list = this.#deps.sessions.list.getSnapshot();
				this.#syncWaiting(config);
				for (const event of events) {
					if (event.kind !== "completed" && event.kind !== "failed") continue;
					if (list.byId[event.sessionId]?.origin === "subagent") continue;
					if (this.#canDeliver(config) && this.enabledFor(config, event)) {
						const turn = this.#turn(event.sessionId, next.get(event.sessionId));
						this.#completions.set(event.sessionId, {
							...event,
							turn
						});
					}
				}
				if (events.length > 0 || this.#completions.size > 0) this.#scheduleFlush();
				this.#scheduleReminder();
				this.publishAttention();
			}
			/** The session list carries the inbox, goal and delegation facts quiescence depends on. */
			onList() {
				if (this.#done) return;
				if (this.#completions.size > 0) {
					const config = this.config();
					for (const event of this.#completions.values()) if (this.#currentCompletion(event, config) && this.#settled(event.sessionId)) {
						this.#scheduleFlush();
						break;
					}
				}
				this.publishAttention();
			}
			#onGoalChange(change) {
				if (this.#done) return;
				if (change.goal === void 0) this.#goalActivation.delete(change.sessionId);
				else this.#goalActivation.set(change.sessionId, change.goal);
				if (this.#completions.size > 0) this.#scheduleFlush();
				this.publishAttention();
			}
			#projectionValues(sessionId, list) {
				return list.projectionsBySession?.[sessionId]?.values ?? list.byId[sessionId]?.projectionValues;
			}
			/** Queued input (user, goal round, or a delivered subagent result) is still work to run. */
			#hasQueuedInput(sessionId, list) {
				const inbox = this.#projectionValues(sessionId, list)?.inbox;
				if (inbox === void 0 || inbox === null) return false;
				return (inbox["next-turn"]?.length ?? 0) + (inbox["next-step"]?.length ?? 0) > 0;
			}
			/**
			* An active goal continues automatically only while its live process-local
			* activation is `armed`. The durable projection carries the exact ref; the
			* optional goal face answers the live activation and forwards changes.
			*/
			#goalContinuing(sessionId, list) {
				const goal = this.#projectionValues(sessionId, list)?.goal?.goal;
				if (goal === void 0 || goal.phase !== "active") return false;
				if (typeof goal.id !== "string" || typeof goal.revision !== "number") return false;
				const cached = this.#goalActivation.get(sessionId);
				if (cached !== void 0 && cached.id === goal.id && cached.revision === goal.revision) return cached.activation === "armed";
				const goals = this.#deps.goals;
				if (goals === void 0) return false;
				if (!this.#goalReads.has(sessionId)) {
					this.#goalReads.add(sessionId);
					const fallback = {
						id: goal.id,
						revision: goal.revision,
						activation: "disarmed"
					};
					const settle = (result) => {
						if (this.#done) return;
						this.#goalReads.delete(sessionId);
						this.#goalActivation.set(sessionId, result ?? fallback);
						if (this.#completions.size > 0) this.#scheduleFlush();
						this.publishAttention();
					};
					let pending;
					try {
						pending = goals.read(sessionId);
					} catch {
						pending = Promise.resolve(void 0);
					}
					pending.then(settle, () => {
						settle(void 0);
					});
				}
				return true;
			}
			/** Subagent sessions whose direct or indirect creator is this session. */
			#descendants(rootId, list) {
				const children = /* @__PURE__ */ new Map();
				for (const row of Object.values(list.byId)) {
					if (row.origin !== "subagent" || typeof row.parentId !== "string") continue;
					const group = children.get(row.parentId);
					if (group === void 0) children.set(row.parentId, [row.id]);
					else group.push(row.id);
				}
				const seen = /* @__PURE__ */ new Set();
				const stack = [...children.get(rootId) ?? []];
				while (stack.length > 0) {
					const id = stack.pop();
					if (seen.has(id)) continue;
					seen.add(id);
					stack.push(...children.get(id) ?? []);
				}
				return seen;
			}
			/** Anything that will still run or already runs makes one session non-quiescent. */
			#sessionBusy(sessionId, list) {
				const status = this.#deps.status.getSnapshot().get(sessionId);
				const row = list.byId[sessionId];
				if ((status?.running ?? row?.running) === true) return true;
				if (this.#hasQueuedInput(sessionId, list)) return true;
				return this.#goalContinuing(sessionId, list);
			}
			/** A completion is due only when the conversation and its whole subagent tree are quiescent. */
			#settled(sessionId) {
				const list = this.#deps.sessions.list.getSnapshot();
				if (this.#sessionBusy(sessionId, list)) return false;
				for (const child of this.#descendants(sessionId, list)) if (this.#sessionBusy(child, list)) return false;
				return true;
			}
			/** One state machine per live interaction. A replacement inherits the
			* session's cooldown. An answer or departure removes it entirely. */
			#syncWaiting(config) {
				let changed = false;
				for (const id of this.#waiting.keys()) if (this.#previous.get(id)?.pendingKey === void 0) this.#waiting.delete(id);
				for (const [sessionId, facts] of this.#previous) {
					if (facts.pendingKey === void 0) continue;
					const kind = eventKindOfInteraction(facts.pendingKind);
					if (!config.enabled || !this.enabledFor(config, {
						sessionId,
						kind
					})) {
						this.#waiting.delete(sessionId);
						continue;
					}
					const prior = this.#waiting.get(sessionId);
					if (prior?.pendingKey === facts.pendingKey && prior.kind === kind) continue;
					this.#waiting.set(sessionId, {
						sessionId,
						kind,
						pendingKey: facts.pendingKey,
						lastSent: prior?.lastSent,
						phase: "initial"
					});
					changed = true;
				}
				return changed;
			}
			#scheduleFlush() {
				if (this.#cancelFlush !== void 0) return;
				this.#cancelFlush = this.#deps.env.schedule(() => {
					this.#cancelFlush = void 0;
					this.flush();
				}, 800);
			}
			#scheduleReminder() {
				this.#cancelReminder?.();
				this.#cancelReminder = void 0;
				if (this.#done || !this.#canDeliver(this.config())) return;
				let deadline = 1e400;
				for (const event of this.#waiting.values()) if (event.phase !== "done" && event.lastSent !== void 0) deadline = Math.min(deadline, event.lastSent + WAITING_COOLDOWN_MS);
				if (deadline === 1e400) return;
				this.#cancelReminder = this.#deps.env.schedule(() => {
					this.#cancelReminder = void 0;
					this.flush();
				}, Math.max(0, deadline - this.#deps.env.now()));
			}
			#onFocusChange() {
				if (this.#done) return;
				if (!this.#canDeliver(this.config())) {
					this.#completions.clear();
					this.#scheduleReminder();
				} else if (this.#waiting.size > 0) this.flush();
				else if (this.#completions.size > 0) this.#scheduleFlush();
				this.publishAttention();
			}
			#currentCompletion(event, config) {
				const row = this.#deps.status.getSnapshot().get(event.sessionId);
				if (this.#done || !this.#canDeliver(config) || !this.enabledFor(config, event) || !row?.completionUnread || row.completionFailed !== (event.kind === "failed")) return false;
				const facts = this.#previous.get(event.sessionId);
				return facts !== void 0 && (event.turn === void 0 || event.turn === this.#turn(event.sessionId, facts));
			}
			/** Merge due reminders and unread completions, checking current state at delivery. */
			flush() {
				if (this.#done) return;
				this.#cancelFlush?.();
				this.#cancelFlush = void 0;
				const config = this.config();
				if (!this.#canDeliver(config)) {
					this.#completions.clear();
					return;
				}
				const ready = [];
				const held = /* @__PURE__ */ new Map();
				for (const event of this.#completions.values()) {
					if (!this.#currentCompletion(event, config)) continue;
					if (this.#settled(event.sessionId)) ready.push(event);
					else held.set(event.sessionId, event);
				}
				this.#completions.clear();
				for (const [id, event] of held) this.#completions.set(id, event);
				const now = this.#deps.env.now();
				const status = this.#deps.status.getSnapshot();
				const due = [];
				for (const [id, event] of this.#waiting) {
					const current = status.get(id)?.pendingInteraction;
					if (current?.key !== event.pendingKey || eventKindOfInteraction(current.kind) !== event.kind || !this.enabledFor(config, event)) this.#waiting.delete(id);
					else if (event.phase !== "done" && (event.lastSent === void 0 || now - event.lastSent >= 6e4)) due.push(event);
				}
				const candidate = due[0] ?? ready.sort((a, b) => PRIORITY[b.kind] - PRIORITY[a.kind])[0];
				for (const event of due) {
					event.lastSent = now;
					event.phase = event.phase === "initial" ? "repeat" : "done";
				}
				this.#scheduleReminder();
				if (candidate === void 0) return;
				const { sessionId, kind } = candidate;
				const waitingOthers = this.#waiting.size - (this.#waiting.has(sessionId) ? 1 : 0);
				const summary = this.#deps.sessions.list.getSnapshot().byId[sessionId];
				const turn = "turn" in candidate ? candidate.turn : void 0;
				const entry = this.#outlineEntry(sessionId, turn);
				const preview = config.bodyMode !== "session-name" && (turn === void 0 || entry !== void 0) ? entry?.response : void 0;
				this.#deps.channels.notify({
					kind,
					sessionId,
					title: summary?.displayTitle ?? "",
					workspace: summary?.cwd === void 0 ? void 0 : basenameOf(summary.cwd),
					...preview ? { preview } : {},
					bodyMode: config.bodyMode,
					...config.bodyMode === "llm-summary" && config.summaryModel && turn !== void 0 ? { turn } : {},
					...waitingOthers > 0 ? { waitingOthers } : {}
				}, () => {
					if (this.#done) return false;
					const current = this.config();
					if (current.bodyMode !== config.bodyMode) return false;
					if (!("pendingKey" in candidate)) return this.#currentCompletion(candidate, current);
					const pending = this.#deps.status.getSnapshot().get(candidate.sessionId)?.pendingInteraction;
					return this.#canDeliver(current) && this.enabledFor(current, candidate) && pending !== void 0 && pending.key === candidate.pendingKey && eventKindOfInteraction(pending.kind) === candidate.kind;
				});
			}
			enabledFor(config, event) {
				switch (event.kind) {
					case "completed": return config.events.completed;
					case "failed": return config.events.failed;
					case "approval": return config.events.approval;
					default: return config.events.question;
				}
			}
			/** Sessions that need the user, for the title-flash count. */
			publishAttention() {
				if (this.#done) return;
				const config = this.config();
				const list = this.#deps.sessions.list.getSnapshot();
				let count = 0;
				for (const [sessionId, facts] of this.#previous) if (facts.unread && (facts.failed ? config.events.failed : config.events.completed)) {
					if (list.byId[sessionId]?.origin !== "subagent" && this.#settled(sessionId)) count += 1;
				} else if (facts.pendingKey !== void 0 && this.enabledFor(config, {
					kind: eventKindOfInteraction(facts.pendingKind),
					sessionId
				})) count += 1;
				const active = config.enabled && config.titleFlash && count > 0 && (config.condition === "always" || !this.#deps.env.viewVisible());
				if (this.#attention !== void 0 && this.#attention[0] === active && this.#attention[1] === count) return;
				this.#attention = [active, count];
				this.#deps.channels.setAttention(active, count);
			}
		};
		// src/client/locales.ts
		/**
		* Browser-side copy. Both built-in locales are required by the platform's typed
		* registration, and a missing key is a compile error because `en` is typed
		* against the Chinese dictionary's key union.
		*/
		const LOCALE_NS = "lite-notify";
		const zh = {
			configSummary: "会话完成、失败或等待你处理（批准 / 提问 / 计划确认）时提醒：系统通知、提示音、标题闪烁；默认窗口失焦或隐藏时才提醒。",
			intro: "默认只在 DSH 窗口失焦或隐藏时提醒。离开窗口时会补发仍待处理的审批和提问。聚焦期间的完成和失败记录可在侧边栏查看。",
			sectionEvents: "提醒事件",
			sectionBehavior: "触发时机",
			sectionChannels: "提醒方式",
			sectionBody: "通知内容",
			master: "启用提醒",
			eventCompleted: "任务完成",
			eventFailed: "任务失败",
			eventApproval: "等待批准",
			eventQuestion: "提问 / 计划确认 / 其他待处理",
			eventNeedsYou: "需要你处理",
			conditionLabel: "提醒条件",
			conditionUnfocused: "仅失焦或隐藏时",
			conditionAlways: "总是",
			sound: "提示音",
			titleFlash: "标题闪烁",
			notificationLabel: "系统通知",
			permissionGranted: "已允许",
			permissionDefault: "未授权",
			permissionDenied: "已被拒绝",
			permissionUnsupported: "当前环境不支持",
			permissionButton: "启用系统通知",
			permissionHint: "系统通知已被拒绝；提示音与标题闪烁不受影响。如需恢复，请在浏览器或应用的站点设置中允许通知。",
			testButton: "测试提醒",
			testAlertButton: "试听等待音",
			testTitle: "测试提醒",
			testBody: "这是一条测试提醒。",
			waitingOthers: "另有 {n} 个会话在等待处理",
			notificationSystemNote: "若已在系统设置中关闭本应用的通知，这里会显示\"已发送\"但系统不展示。",
			testNotificationSent: "系统通知已发送",
			testNotificationSkipped: "系统通知未发送（尚未授权）",
			testChimePlayed: "提示音已播放",
			testChimeBlocked: "提示音被浏览器挂起：点击页面任意处后重试",
			bodyModeLabel: "正文方案",
			bodyModeSessionName: "会话名",
			bodyModeReplyPreview: "回复预览",
			bodyModeLlmSummary: "AI 总结",
			bodyModeHint: "回复预览显示回复开头约 120 字。启用 AI 总结后，插件会在发送完成或失败通知前，把本轮回复开头最多 4000 字发给所选模型，消耗 token。最多等待 6 秒，未取得摘要时显示本轮预览或会话名。",
			summaryModelLabel: "总结模型",
			summaryModelHint: "生成 AI 总结所用的模型（来自当前模型目录）。未选择时自动回退到回复预览。",
			summaryModelUnavailable: "模型目录不可用，暂时无法选择总结模型。",
			summaryModelPlaceholder: "选择总结模型",
			summaryPromptLabel: "总结提示词",
			summaryPromptHint: "决定 AI 总结的语气、长度与语言，直接编辑即可（失焦时保存）。摘要语言默认跟随 DSH 界面语言；下方按钮为内置风格。",
			summaryPromptPlaceholder: "留空使用默认提示词",
			presetDefault: "默认",
			presetEnglish: "English",
			presetDefaultText: "把这段 AI 助手的回复改写成一句直接说给用户本人听的通知：用\"你\"称呼用户，一句话告诉他结果或需要他知道的事。不超过 20 个字，只输出这一句话；自然直接，禁止客观转述，不加前缀、引号或解释。",
			presetEnglishText: "Write one short notification in English. Address the user directly and state the outcome in under 15 words. Output only the notification.",
			summaryGrantHint: "系统通知需在下方设置中授权。",
			untitled: "会话",
			readonly: "当前设置只读。",
			settingsLoading: "设置加载中…",
			settingsUnavailable: "设置当前不可用。",
			writeFailed: "设置写入失败，请重试。"
		};
		const en = {
			configSummary: "Reminds you when a session finishes, fails, or waits for you (approval / question / plan review): system notification, chime, and title flash; only while the window is unfocused or hidden by default.",
			intro: "By default, reminders appear when DSH is hidden or unfocused. Pending approvals and questions surface when you leave. Completions and failures that occurred while focused remain in the sidebar.",
			sectionEvents: "Events",
			sectionBehavior: "When to notify",
			sectionChannels: "Channels",
			sectionBody: "Notification body",
			master: "Enable reminders",
			eventCompleted: "Task finished",
			eventFailed: "Task failed",
			eventApproval: "Approval waiting",
			eventQuestion: "Question / plan review / other pending",
			eventNeedsYou: "Needs you",
			conditionLabel: "Notify when",
			conditionUnfocused: "Unfocused or hidden only",
			conditionAlways: "Always",
			sound: "Chime",
			titleFlash: "Title flash",
			notificationLabel: "System notification",
			permissionGranted: "Allowed",
			permissionDefault: "Not granted",
			permissionDenied: "Denied",
			permissionUnsupported: "Unsupported here",
			permissionButton: "Enable system notifications",
			permissionHint: "System notifications were denied; the chime and title flash keep working. To recover, allow notifications for this site in the browser or app settings.",
			testButton: "Send a test",
			testAlertButton: "Preview the alert tone",
			testTitle: "Test reminder",
			testBody: "This is a test reminder.",
			waitingOthers: "{n} more session(s) waiting",
			notificationSystemNote: "If notifications for this app are turned off in system settings, a test may report \"sent\" while the system hides it.",
			testNotificationSent: "System notification sent",
			testNotificationSkipped: "System notification skipped (not granted)",
			testChimePlayed: "Chime played",
			testChimeBlocked: "Chime suspended by the browser: click the page once and retry",
			bodyModeLabel: "Body",
			bodyModeSessionName: "Session name",
			bodyModeReplyPreview: "Reply preview",
			bodyModeLlmSummary: "AI summary",
			bodyModeHint: "Reply previews show about 120 characters. AI summaries send up to 4,000 characters from the same turn to the selected model for completion and failure notifications. This uses tokens. After six seconds the notification falls back to the matching preview or session name.",
			summaryModelLabel: "Summary model",
			summaryModelHint: "The model used to produce AI summaries (from the current model catalog). Without a choice the notifier falls back to the reply preview.",
			summaryModelUnavailable: "The model catalog is unavailable; the summary model cannot be picked right now.",
			summaryModelPlaceholder: "Pick a summary model",
			summaryPromptLabel: "Summary prompt",
			summaryPromptHint: "Controls the tone, length, and language of the AI summary. Edit freely (saved on blur). The summary language follows the DSH interface language by default; the buttons below are built-in styles.",
			summaryPromptPlaceholder: "Leave empty to use the built-in prompt",
			presetDefault: "Default",
			presetEnglish: "中文",
			presetDefaultText: "Rewrite this AI assistant reply as one short sentence addressed to the user: the outcome and anything they should know. Under 15 words; output only that sentence.",
			presetEnglishText: "用不超过 80 字的中文，把这段 AI 助手回复改写成直接说给用户本人听的通知（用\"你\"称呼），只输出摘要文本，不要前缀、引号或解释。",
			summaryGrantHint: "System notifications need a one-time grant in the settings below.",
			untitled: "Session",
			readonly: "Settings are read-only.",
			settingsLoading: "Loading settings…",
			settingsUnavailable: "Settings are unavailable right now.",
			writeFailed: "The settings write failed; please retry."
		};
		// src/client/index.tsx
		/** Client entry: watch the session status table and run the reminder channels. */
		const inject = [
			"uiSession",
			"uiSession:sessionStatus",
			"sessions",
			"locale",
			"remote",
			"configForms",
			"slots",
			"remote:models"
		];
		/** How long a completion notification waits for the AI summary before falling back. */
		const SUMMARY_WAIT_MS = 6e3;
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(LOCALE_NS, {
				zh,
				en
			}), "dsh-lite-notify: dictionaries");
			const t = ctx.locale.bind(LOCALE_NS);
			let navigate;
			const settings = notifierSettings(ctx.configForms.get(SETTINGS_NS));
			const titleChannel = createTitleChannel();
			const channels = {
				notify: (dispatch, stillCurrent) => {
					const { sessionId, turn } = dispatch;
					if (settings.getSnapshot().value?.sound ?? true) playChime(chimeKindFor(dispatch.kind));
					if (notificationPermission() !== "granted") return;
					if (dispatch.bodyMode !== "llm-summary" || turn === void 0 || dispatch.kind !== "completed" && dispatch.kind !== "failed") {
						showNotification(t, dispatch, navigate);
						return;
					}
					const service = remoteService(ctx, "remote:notifierState");
					if (!service) return showNotification(t, dispatch, navigate);
					const request = async () => service.getSummary(sessionId, turn, SUMMARY_WAIT_MS);
					withTimeout(request(), 7e3).then((result) => {
						if (!stillCurrent()) return;
						const entry = result?.ok ? result.value : void 0;
						const text = entry?.sessionId === sessionId && entry.turn === turn ? entry.text : "";
						showNotification(t, {
							...dispatch,
							preview: text || dispatch.preview
						}, navigate);
					});
				},
				setAttention: (active, count) => {
					titleChannel.update(active, count);
				}
			};
			const env = {
				now: () => Date.now(),
				viewVisible: () => typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus(),
				schedule: (callback, ms) => {
					const handle = setTimeout(callback, ms);
					return () => {
						clearTimeout(handle);
					};
				},
				onFocusChange: (callback) => {
					if (typeof document === "undefined") return () => {};
					document.addEventListener("visibilitychange", callback);
					window.addEventListener("focus", callback);
					window.addEventListener("blur", callback);
					return () => {
						document.removeEventListener("visibilitychange", callback);
						window.removeEventListener("focus", callback);
						window.removeEventListener("blur", callback);
					};
				}
			};
			const goals = (() => {
				const remote = remoteService(ctx, "remote:goals");
				const on = ctx.remote.$on?.bind(ctx.remote);
				if (remote === void 0 || typeof remote.get !== "function" || on === void 0) return void 0;
				return {
					read: async (sessionId) => {
						try {
							const result = await remote.get(sessionId);
							return result?.ok === true ? result.value : void 0;
						} catch {
							return;
						}
					},
					subscribe: (listener) => on("goal/activation-changed", (payload) => {
						if (payload === null || typeof payload !== "object") return;
						const event = payload;
						if (typeof event.sessionId !== "string") return;
						const raw = event.goal;
						if (raw === null || typeof raw !== "object") {
							listener({ sessionId: event.sessionId });
							return;
						}
						const goal = raw;
						if (typeof goal.id !== "string" || typeof goal.revision !== "number" || goal.activation !== "armed" && goal.activation !== "disarmed") return;
						listener({
							sessionId: event.sessionId,
							goal: {
								id: goal.id,
								revision: goal.revision,
								activation: goal.activation
							}
						});
					})
				};
			})();
			const store = new NotifierStore({
				status: ctx.uiSession.sessionStatus,
				sessions: ctx.sessions,
				settings,
				channels,
				env,
				...goals === void 0 ? {} : { goals }
			});
			ctx.effect(() => store.start(), "dsh-lite-notify: session status watch");
			ctx.effect(() => () => {
				titleChannel.dispose();
			}, "dsh-lite-notify: title flash");
			const seat = () => ({
				settings,
				modelCatalog: async () => {
					const service = ctx.get("remote:models");
					if (service === void 0) return void 0;
					const result = await service.catalog();
					return result.ok === true ? result.value : void 0;
				},
				notifier: {
					permission: () => notificationPermission(),
					requestPermission: async () => {
						await requestNotificationPermission();
					},
					test: () => sendTest(t),
					previewAlert: () => previewAlertChime()
				}
			});
			const registerConfigSlot = (slotName, key) => {
				ctx.slots.inject(slotName, () => ctx.slots.register({
					name: slotName,
					key,
					locale: LOCALE_NS,
					inject: seat
				}, (props) => props.view === "summary" ? props.t("configSummary") + (notificationPermission() === "default" ? " " + props.t("summaryGrantHint") : "") : (0, react.createElement)(SettingsSection, props)));
			};
			registerConfigSlot("plugins.row.config", "dsh-lite-notify#lite-notify");
			registerConfigSlot("plugins.bundle.config", "dsh-lite-notify");
			ctx.inject(["uiWorkspace"], (ctx2) => {
				navigate = (sessionId) => {
					try {
						ctx2.uiWorkspace?.openSession(sessionId);
					} catch {}
				};
			});
			ctx.effect(() => {
				let dispose;
				let cancelled = false;
				const syncLocale = () => {
					const service = remoteService(ctx, "remote:notifierState");
					if (service === void 0) return;
					service.setLocale(ctx.locale.getSnapshot().active.startsWith("zh") ? "zh" : "en").catch(() => {});
				};
				ctx.remote.$mount(CONTRIBUTION).then((off) => {
					if (cancelled) {
						off();
						return;
					}
					dispose = off;
					syncLocale();
				}, (error) => {
					console.error("dsh-lite-notify: notifierState contribution did not mount", error);
				});
				const offLocale = ctx.locale.subscribe(syncLocale);
				return () => {
					cancelled = true;
					dispose?.();
					offLocale();
				};
			}, "dsh-lite-notify: notifierState contribution");
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
