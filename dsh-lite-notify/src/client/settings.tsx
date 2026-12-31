/** Plugin-row settings page: event switches, condition, and channel controls. */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import type { NotificationBodyMode, NotifyCondition, NotifierConfig } from '../shared/config.ts'
import type { TestReport } from './notify.ts'
import { settingsEditable, type NotifierSettingsScope } from './settings-scope.ts'
import type { ModelCatalogLike, ModelRoute, Translate } from './types.ts'

export interface NotifierControls {
  permission(): 'default' | 'granted' | 'denied' | 'unsupported'
  requestPermission(): Promise<void>
  test(): TestReport
  previewAlert(): boolean
}

export interface SettingsSectionProps {
  view: 'summary' | 'page'
  settings: NotifierSettingsScope
  notifier: NotifierControls
  modelCatalog?: () => Promise<ModelCatalogLike | undefined>
  t: Translate
}

function Styles() {
  return <style>{`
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
`}</style>
}

function Switch({ checked, disabled, label, onChange }: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <button type="button" role="switch" className="dsh-lite-notify-switch" aria-checked={checked}
      aria-label={label} disabled={disabled} onClick={() => { if (!disabled) onChange(!checked) }}>
      <span aria-hidden="true" />
    </button>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="dsh-lite-notify-row">
      <span>{label}</span>
      {children}
    </div>
  )
}

const FALLBACK_CONFIG: NotifierConfig = {
  enabled: true,
  condition: 'unfocused',
  events: { completed: true, failed: true, approval: true, question: true },
  sound: true,
  titleFlash: true,
  bodyMode: 'reply-preview',
  summaryModel: undefined,
  summaryPrompt: undefined,
}

export function SettingsSection(props: SettingsSectionProps) {
  const { settings, notifier, modelCatalog, t } = props
  const snapshot = useSyncExternalStore(settings.subscribe, settings.getSnapshot)
  const config: NotifierConfig = snapshot.value ?? FALLBACK_CONFIG
  const [permission, setPermission] = useState(notifier.permission)
  const [error, setError] = useState<string>()
  const [testReport, setTestReport] = useState<string>()
  const [catalog, setCatalog] = useState<ModelCatalogLike>()
  const [promptDraft, setPromptDraft] = useState('')

  // The permission can change outside this page (browser site settings); refresh
  // whenever the user comes back to the window or the tab becomes visible.
  useEffect(() => {
    const refresh = (): void => { setPermission(notifier.permission()) }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [notifier])

  // The model catalog feeds the AI-summary picker; it arrives asynchronously.
  useEffect(() => {
    if (modelCatalog === undefined) return
    let cancelled = false
    void modelCatalog().then(result => {
      if (!cancelled) setCatalog(result)
    }, () => {
      if (!cancelled) setCatalog(undefined)
    })
    return () => { cancelled = true }
  }, [modelCatalog])

  const modelRoutes: Array<{ route: ModelRoute; label: string }> = useMemo(() => {
    const routes: Array<{ route: ModelRoute; label: string }> = []
    for (const group of catalog?.groups ?? []) {
      for (const model of group.models) {
        routes.push({ route: { provider: group.id, model: model.id }, label: `${group.name} / ${model.name}` })
      }
    }
    return routes
  }, [catalog])

  // Keep the editable prompt in step with the stored value (which loads async).
  useEffect(() => {
    setPromptDraft(config.summaryPrompt ?? '')
  }, [config.summaryPrompt])

  const controlsDisabled = !settingsEditable(snapshot)
  const write = (path: string[], value: boolean | string | { provider: string; model: string }): void => {
    settings.mutate([{ op: 'set', path, value }]).then(accepted => {
      setError(accepted ? undefined : t('writeFailed'))
    }, () => {
      setError(t('writeFailed'))
    })
  }

  const eventRows: Array<{ key: keyof NotifierConfig['events']; label: string }> = [
    { key: 'approval', label: t('eventApproval') },
    { key: 'question', label: t('eventQuestion') },
    { key: 'completed', label: t('eventCompleted') },
    { key: 'failed', label: t('eventFailed') },
  ]
  const conditions: Array<{ value: NotifyCondition; label: string }> = [
    { value: 'unfocused', label: t('conditionUnfocused') },
    { value: 'always', label: t('conditionAlways') },
  ]
  const bodyModes: Array<{ value: NotificationBodyMode; label: string }> = [
    { value: 'session-name', label: t('bodyModeSessionName') },
    { value: 'reply-preview', label: t('bodyModeReplyPreview') },
    { value: 'llm-summary', label: t('bodyModeLlmSummary') },
  ]
  const promptPresets: Array<{ label: string; text: string }> = [
    { label: t('presetDefault'), text: t('presetDefaultText') },
    { label: t('presetEnglish'), text: t('presetEnglishText') },
  ]

  const requestAccess = async (): Promise<void> => {
    await notifier.requestPermission()
    setPermission(notifier.permission())
  }

  const runTest = (): void => {
    const report = notifier.test()
    setTestReport([
      report.notification ? t('testNotificationSent') : t('testNotificationSkipped'),
      report.chime ? t('testChimePlayed') : t('testChimeBlocked'),
    ].join('；'))
  }

  const runAlertPreview = (): void => {
    setTestReport(notifier.previewAlert() ? t('testChimePlayed') : t('testChimeBlocked'))
  }

  return (
    <div className="dsh-lite-notify-section">
      <Styles />
      <p className="dsh-lite-notify-intro">{t('intro')}</p>
      {error !== undefined ? <p className="dsh-lite-notify-hint" role="alert">{error}</p> : undefined}

      <div className="dsh-lite-notify-group">
        <h4>{t('sectionEvents')}</h4>
        {eventRows.map(row => (
          <Row key={row.key} label={row.label}>
            <Switch checked={config.events[row.key]} disabled={controlsDisabled} label={row.label}
              onChange={checked => write(['events', row.key], checked)} />
          </Row>
        ))}
      </div>

      <div className="dsh-lite-notify-group">
        <h4>{t('sectionBehavior')}</h4>
        <Row label={t('master')}>
          <Switch checked={config.enabled} disabled={controlsDisabled} label={t('master')}
            onChange={checked => write(['enabled'], checked)} />
        </Row>
        <Row label={t('conditionLabel')}>
          <span className="dsh-lite-notify-actions">
            {conditions.map(condition => (
              <button key={condition.value} type="button" className="dsh-lite-notify-button"
                aria-pressed={config.condition === condition.value}
                disabled={controlsDisabled}
                onClick={() => write(['condition'], condition.value)}>
                {condition.label}
              </button>
            ))}
          </span>
        </Row>
      </div>

      <div className="dsh-lite-notify-group">
        <h4>{t('sectionBody')}</h4>
        <Row label={t('bodyModeLabel')}>
          <span className="dsh-lite-notify-actions">
            {bodyModes.map(mode => (
              <button key={mode.value} type="button" className="dsh-lite-notify-button"
                aria-pressed={config.bodyMode === mode.value}
                disabled={controlsDisabled}
                onClick={() => write(['bodyMode'], mode.value)}>
                {mode.label}
              </button>
            ))}
          </span>
        </Row>
        <p className="dsh-lite-notify-hint">{t('bodyModeHint')}</p>
        {config.bodyMode === 'llm-summary' ? (
          <Row label={t('summaryModelLabel')}>
            <select
              className="dsh-lite-notify-select"
              disabled={controlsDisabled || modelRoutes.length === 0}
              aria-label={t('summaryModelLabel')}
              value={config.summaryModel === undefined ? '' : `${config.summaryModel.provider}\u0000${config.summaryModel.model}`}
              onChange={event => {
                const [provider, model] = event.target.value.split('\u0000')
                if (provider !== undefined && model !== undefined && provider !== '' && model !== '') {
                  write(['summaryModel'], { provider, model })
                }
              }}>
              <option value="">{t('summaryModelPlaceholder')}</option>
              {modelRoutes.map(entry => (
                <option key={`${entry.route.provider}\u0000${entry.route.model}`} value={`${entry.route.provider}\u0000${entry.route.model}`}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Row>
        ) : undefined}
        {config.bodyMode === 'llm-summary' ? (
          modelRoutes.length === 0
            ? <p className="dsh-lite-notify-hint">{t('summaryModelUnavailable')}</p>
            : <p className="dsh-lite-notify-hint">{t('summaryModelHint')}</p>
        ) : undefined}
        {config.bodyMode === 'llm-summary' ? (
          <>
            <textarea
              className="dsh-lite-notify-textarea"
              rows={3}
              disabled={controlsDisabled}
              aria-label={t('summaryPromptLabel')}
              placeholder={t('summaryPromptPlaceholder')}
              value={promptDraft}
              onChange={event => setPromptDraft(event.target.value)}
              onBlur={() => {
                if (promptDraft !== (config.summaryPrompt ?? '')) write(['summaryPrompt'], promptDraft)
              }} />
            <div className="dsh-lite-notify-actions">
              {promptPresets.map(preset => (
                <button key={preset.label} type="button" className="dsh-lite-notify-button"
                  disabled={controlsDisabled}
                  onClick={() => {
                    setPromptDraft(preset.text)
                    write(['summaryPrompt'], preset.text)
                  }}>
                  {preset.label}
                </button>
              ))}
            </div>
            <p className="dsh-lite-notify-hint">{t('summaryPromptHint')}</p>
          </>
        ) : undefined}
      </div>

      <div className="dsh-lite-notify-group">
        <h4>{t('sectionChannels')}</h4>
        <Row label={t('notificationLabel')}>
          <span className="dsh-lite-notify-actions">
            <span className="dsh-lite-notify-tag"
              data-tone={permission === 'granted' ? 'success' : permission === 'denied' ? 'warning' : undefined}>
              {t(permission === 'granted' ? 'permissionGranted' : permission === 'denied' ? 'permissionDenied' : permission === 'unsupported' ? 'permissionUnsupported' : 'permissionDefault')}
            </span>
            {permission === 'default'
              ? <button type="button" className="dsh-lite-notify-button" data-variant="primary" onClick={() => { void requestAccess() }}>{t('permissionButton')}</button>
              : undefined}
          </span>
        </Row>
        {permission === 'denied' ? <p className="dsh-lite-notify-hint">{t('permissionHint')}</p> : undefined}
        <Row label={t('sound')}>
          <Switch checked={config.sound} disabled={controlsDisabled} label={t('sound')}
            onChange={checked => write(['sound'], checked)} />
        </Row>
        <Row label={t('titleFlash')}>
          <Switch checked={config.titleFlash} disabled={controlsDisabled} label={t('titleFlash')}
            onChange={checked => write(['titleFlash'], checked)} />
        </Row>
        <div className="dsh-lite-notify-actions">
          <button type="button" className="dsh-lite-notify-button" onClick={runTest}>{t('testButton')}</button>
          <button type="button" className="dsh-lite-notify-button" onClick={runAlertPreview}>{t('testAlertButton')}</button>
        </div>
        {testReport !== undefined ? <p className="dsh-lite-notify-hint" role="status">{testReport}</p> : undefined}
        {snapshot.status === 'loading' ? <p className="dsh-lite-notify-hint">{t('settingsLoading')}</p> : undefined}
        {snapshot.status === 'unavailable' ? <p className="dsh-lite-notify-hint" role="alert">{t('settingsUnavailable')}</p> : undefined}
        {snapshot.status === 'ready' && !snapshot.writable ? <p className="dsh-lite-notify-hint">{t('readonly')}</p> : undefined}
      </div>
    </div>
  )
}
