/** Client entry: watch the session status table and run the reminder channels. */
import { createElement } from 'react'

import { chimeKindFor, notificationPermission, previewAlertChime, requestNotificationPermission, sendTest, showNotification, withTimeout } from './notify.ts'
import { playChime } from './audio.ts'
import { SETTINGS_NS, notifierSettings, type NotifierSettingsScope } from './settings-scope.ts'
import { SettingsSection, type SettingsSectionProps } from './settings.tsx'
import { createTitleChannel } from './title.ts'
import { CONTRIBUTION } from './contribution.ts'
import { remoteService } from './remote.ts'
import type { SummaryEntry } from '../shared/rpc.ts'
import { NotifierStore, type NotifierChannels, type NotifierEnv } from './store.ts'
import { en, LOCALE_NS, zh } from './locales.ts'
import type { ClientContextLike, ModelCatalogLike } from './types.ts'

// Platform services the reminder core and the settings page read.
// `uiSession:sessionStatus` is the Web bundle's status table (running, pending
// interaction, unread completion); without it — for example on a profile
// without the Web bundle — Cordis keeps this plugin inactive instead of
// failing the session. `configForms`/`slots`/`remote:models` are standard
// shell services, so the settings page registers with the core. `uiWorkspace`
// is the one genuinely optional face: it only powers click-through navigation,
// so it mounts in a separate inject below and its absence costs nothing.
export const inject = [
  'uiSession',
  'uiSession:sessionStatus',
  'sessions',
  'locale',
  'remote',
  'configForms',
  'slots',
  'remote:models',
]

/** How long a completion notification waits for the AI summary before falling back. */
const SUMMARY_WAIT_MS = 6_000
/** Transport cap for the immediate peek; the host answers it without waiting. */
const SUMMARY_PEEK_MS = 2_000
/** Client-side safety ceiling over the host's own long-poll cap. */
const SUMMARY_OUTER_MS = 12_000

export function apply(ctx: ClientContextLike): void {
  ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'dsh-lite-notify: dictionaries')
  const t = ctx.locale.bind(LOCALE_NS)

  let navigate: ((sessionId: string) => void) | undefined
  const settings = notifierSettings(ctx.configForms.get(SETTINGS_NS))

  const titleChannel = createTitleChannel()
  const channels: NotifierChannels = {
    notify: dispatch => {
      // AI summaries only apply to completion-shaped events and are worth a
      // short wait; every other event notifies immediately.
      const waitsForSummary = dispatch.bodyMode === 'llm-summary'
        && (dispatch.kind === 'completed' || dispatch.kind === 'failed')
      if (!waitsForSummary) {
        showNotification(t, dispatch, navigate)
      } else {
        void (async () => {
          const service = remoteService<{
            getSummary(sessionId: string, minGeneration: number, maxWaitMs: number): Promise<{ ok: boolean; value?: SummaryEntry }>
            setLocale(language: string): Promise<{ ok: boolean; value?: string }>
          }>(ctx, 'remote:notifierState')
          if (service === undefined) return showNotification(t, dispatch, navigate)
          // Peek the current generation, then long-poll for a fresher one so the
          // body describes the turn that just finished, not the previous one.
          const peek = await withTimeout(service.getSummary(dispatch.sessionId, 1, 0), SUMMARY_PEEK_MS)
          const baseGeneration = peek?.ok === true && peek.value !== undefined ? peek.value.generation : 0
          const waited = await withTimeout(
            service.getSummary(dispatch.sessionId, baseGeneration + 1, SUMMARY_WAIT_MS),
            SUMMARY_OUTER_MS,
          )
          const fresh = waited?.ok === true ? waited.value : undefined
          const text = fresh !== undefined && fresh.generation > baseGeneration && fresh.text !== '' ? fresh.text : undefined
          showNotification(t, { ...dispatch, preview: text ?? dispatch.preview }, navigate)
        })().catch(() => {
          // A summary-fetch failure (e.g. unmounted mid-flight) must never lose
          // the notification itself.
          showNotification(t, dispatch, navigate)
        })
      }
      if (settings.getSnapshot().value?.sound ?? true) playChime(chimeKindFor(dispatch.kind))
    },
    setAttention: (active, count) => { titleChannel.update(active, count) },
  }
  const env: NotifierEnv = {
    now: () => Date.now(),
    viewVisible: () => typeof document !== 'undefined'
      && document.visibilityState === 'visible'
      && document.hasFocus(),
    schedule: (callback, ms) => {
      const handle = setTimeout(callback, ms)
      return () => { clearTimeout(handle) }
    },
    onFocusChange: callback => {
      if (typeof document === 'undefined') return () => {}
      document.addEventListener('visibilitychange', callback)
      window.addEventListener('focus', callback)
      window.addEventListener('blur', callback)
      return () => {
        document.removeEventListener('visibilitychange', callback)
        window.removeEventListener('focus', callback)
        window.removeEventListener('blur', callback)
      }
    },
  }

  const store = new NotifierStore({ status: ctx.uiSession.sessionStatus, sessions: ctx.sessions, settings, channels, env })
  ctx.effect(() => store.start(), 'dsh-lite-notify: session status watch')
  ctx.effect(() => () => { titleChannel.dispose() }, 'dsh-lite-notify: title flash')

  const seat = () => ({
    settings,
    modelCatalog: async (): Promise<ModelCatalogLike | undefined> => {
      const service = ctx.get('remote:models') as { catalog(): Promise<{ ok: boolean; value?: ModelCatalogLike }> } | undefined
      if (service === undefined) return undefined
      const result = await service.catalog()
      return result.ok === true ? result.value : undefined
    },
    notifier: {
      permission: () => notificationPermission(),
      requestPermission: async () => { await requestNotificationPermission() },
      test: () => sendTest(t),
      previewAlert: () => previewAlertChime(),
    },
  })

  // Register the settings on both surfaces: the package page's 设置 tab
  // (plugins.bundle.config, like the polished first-party bundles) and the row
  // detail page (plugins.row.config).
  const registerConfigSlot = (slotName: 'plugins.row.config' | 'plugins.bundle.config', key: string): void => {
    ctx.slots.inject(slotName, () =>
      ctx.slots.register(
        {
          name: slotName,
          key,
          locale: LOCALE_NS,
          inject: seat,
        },
        (props: SettingsSectionProps) => props.view === 'summary'
          ? props.t('configSummary') + (notificationPermission() === 'default' ? ' ' + props.t('summaryGrantHint') : '')
          : createElement(SettingsSection, props),
      ),
    )
  }
  registerConfigSlot('plugins.row.config', 'dsh-lite-notify#lite-notify')
  registerConfigSlot('plugins.bundle.config', 'dsh-lite-notify')

  // Navigation is the one optional face: the workspace service exists in the
  // standard shell, but a profile without it only loses click-through.
  ctx.inject(['uiWorkspace'], (ctx2) => {
    navigate = (sessionId: string): void => {
      try { ctx2.uiWorkspace?.openSession(sessionId) } catch { /* a failed navigation degrades to window focus */ }
    }
  })

  // The notifierState remote is this plugin's own contribution; it mounts after
  // the client fiber starts, so it must stay out of `inject` (declaring it there
  // would deadlock: the service only exists after the mount).
  ctx.effect(() => {
    let dispose: (() => void) | undefined
    let cancelled = false
    const syncLocale = (): void => {
      const service = remoteService<{ setLocale(language: string): Promise<{ ok: boolean; value?: string }> }>(ctx, 'remote:notifierState')
      if (service === undefined) return
      void service.setLocale(ctx.locale.getSnapshot().active.startsWith('zh') ? 'zh' : 'en').catch(() => {})
    }
    void ctx.remote.$mount(CONTRIBUTION).then(
      (off: () => void) => {
        if (cancelled) { off(); return }
        dispose = off
        syncLocale()
      },
      (error: unknown) => {
        console.error('dsh-lite-notify: notifierState contribution did not mount', error)
      },
    )
    // 摘要语言跟随界面语言：界面切换时同步给宿主。
    const offLocale = ctx.locale.subscribe(syncLocale)
    return () => {
      cancelled = true
      dispose?.()
      offLocale()
    }
  }, 'dsh-lite-notify: notifierState contribution')
}
