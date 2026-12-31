/** How the notifier decides to alert. */
export type NotifyCondition = 'unfocused' | 'always'

/** What the notification body shows. */
export type NotificationBodyMode = 'session-name' | 'reply-preview' | 'llm-summary'

/** The model used for AI summaries (only relevant in `llm-summary` mode). */
export interface SummaryModelConfig {
  provider: string
  model: string
}

/** Which events may produce a notification. */
export interface NotifierEventsConfig {
  /** A turn completed and nobody has read it yet. */
  completed: boolean
  /** The latest unread completion ended with an execution error. */
  failed: boolean
  /** An approval (tool permission) request is waiting. */
  approval: boolean
  /** A question, plan review, or any other pending interaction is waiting. */
  question: boolean
}

/** The plugin's whole configuration, persisted in the DSH settings namespace. */
export interface NotifierConfig {
  /** Master switch; when false the plugin stays completely silent. */
  enabled: boolean
  /** When to alert: only while the window is unfocused or hidden, or always. */
  condition: NotifyCondition
  events: NotifierEventsConfig
  /** Play the WebAudio chime next to the system notification. */
  sound: boolean
  /** Flash the document title while sessions need attention. */
  titleFlash: boolean
  /** What the notification body shows. */
  bodyMode: NotificationBodyMode
  /** The model that produces AI summaries; `undefined` until the user picks one. */
  summaryModel: SummaryModelConfig | undefined
  /** Custom summarization prompt; `undefined` means the built-in default. */
  summaryPrompt: string | undefined
}

export const DEFAULT_CONFIG: NotifierConfig = {
  enabled: true,
  condition: 'unfocused',
  events: {
    completed: true,
    failed: true,
    approval: true,
    question: true,
  },
  sound: true,
  titleFlash: true,
  bodyMode: 'reply-preview',
  summaryModel: undefined,
  summaryPrompt: undefined,
}

const CONDITIONS: readonly NotifyCondition[] = ['unfocused', 'always']

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function boolOr(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  // Hand-edited documents commonly carry 0/1 or 'true'/'false'; both are
  // unambiguous, so honor them instead of silently reverting to the default.
  if (value === 0 || value === 1) return value === 1
  if (value === 'true') return true
  if (value === 'false') return false
  return fallback
}

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeBodyMode(value: unknown): NotificationBodyMode {
  const raw = typeof value === 'string' ? value : ''
  const modes: readonly NotificationBodyMode[] = ['session-name', 'reply-preview', 'llm-summary']
  return modes.includes(raw as NotificationBodyMode) ? (raw as NotificationBodyMode) : DEFAULT_CONFIG.bodyMode
}

function normalizeSummaryModel(value: unknown): SummaryModelConfig | undefined {
  const root = asRecord(value) ?? {}
  const provider = cleanString(root.provider)
  const model = cleanString(root.model)
  return provider !== '' && model !== '' ? { provider, model } : undefined
}

function normalizeSummaryPrompt(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : ''
  return text === '' ? undefined : text
}

function normalizeEvents(value: unknown): NotifierEventsConfig {
  const root = asRecord(value) ?? {}
  const defaults = DEFAULT_CONFIG.events
  return {
    completed: boolOr(root.completed, defaults.completed),
    failed: boolOr(root.failed, defaults.failed),
    approval: boolOr(root.approval, defaults.approval),
    question: boolOr(root.question, defaults.question),
  }
}

/**
 * Turn whatever the hand-editable settings document contains into a usable
 * config. Deliberately never throws: a dirty section must not block the plugin
 * from loading. Malformed pieces fall back to defaults instead.
 */
export function normalizeConfig(raw: unknown): NotifierConfig {
  const root = asRecord(raw) ?? {}
  const rawCondition = typeof root.condition === 'string' ? root.condition : ''
  return {
    enabled: boolOr(root.enabled, DEFAULT_CONFIG.enabled),
    condition: CONDITIONS.includes(rawCondition as NotifyCondition)
      ? (rawCondition as NotifyCondition)
      : DEFAULT_CONFIG.condition,
    events: normalizeEvents(root.events),
    sound: boolOr(root.sound, DEFAULT_CONFIG.sound),
    titleFlash: boolOr(root.titleFlash, DEFAULT_CONFIG.titleFlash),
    bodyMode: normalizeBodyMode(root.bodyMode),
    summaryModel: normalizeSummaryModel(root.summaryModel),
    summaryPrompt: normalizeSummaryPrompt(root.summaryPrompt),
  }
}
