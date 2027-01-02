/** Client entry: watch the session status table and run the reminder channels. */
import { createElement } from 'react'

import { chimeKindFor, notificationPermission, previewAlertChime, requestNotificationPermission, sendTest, showNotification, withTimeout } from './notify.ts'
import { playChime } from './audio.ts'
import { SETTINGS_NS, notifierSettings } from './settings-scope.ts'
import { SettingsSection, type SettingsSectionProps } from './settings.tsx'
import { createTitleChannel } from './title.ts'
import { CONTRIBUTION } from './contribution.ts'
import { remoteService } from './remote.ts'
import type { SummaryEntry } from '../shared/rpc.ts'
import { NotifierStore, type GoalActivationRef, type NotifierChannels, type NotifierEnv, type NotifierGoalActivity } from './store.ts'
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

export function apply(ctx: ClientContextLike): void {
  ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'dsh-lite-notify: dictionaries')
  const t = ctx.locale.bind(LOCALE_NS)

  let navigate: ((sessionId: string) => void) | undefined
  const settings = notifierSettings(ctx.configForms.get(SETTINGS_NS))

  const titleChannel = createTitleChannel()
  const channels: NotifierChannels = {
    notify: (dispatch, stillCurrent) => {
      const { sessionId, turn } = dispatch
      if (settings.getSnapshot().value?.sound ?? true) playChime(chimeKindFor(dispatch.kind))
      if (notificationPermission() !== 'granted') return
      if (dispatch.bodyMode !== 'llm-summary' || turn === undefined ||
        (dispatch.kind !== 'completed' && dispatch.kind !== 'failed')) {
        showNotification(t, dispatch, navigate)
        return
      }
      const service = remoteService<{
        getSummary(sessionId: string, turn: number, maxWaitMs: number): Promise<{ ok: boolean; value?: SummaryEntry }>
      }>(ctx, 'remote:notifierState')
      if (!service) return showNotification(t, dispatch, navigate)
      // One exact-turn request, including the transport in the wait budget.
      // A late response cannot resurrect a read, muted or superseded event.
      const request = async () => service.getSummary(sessionId, turn, SUMMARY_WAIT_MS)
      // Give the host's own timeout budget a 1s transport margin so a structured
      // timeout result can arrive before the client falls back on its own.
      void withTimeout(request(), SUMMARY_WAIT_MS + 1_000).then(result => {
        if (!stillCurrent()) return
        const entry = result?.ok ? result.value : undefined
        const text = entry?.sessionId === sessionId && entry.turn === turn ? entry.text : ''
        showNotification(t, { ...dispatch, preview: text || dispatch.preview }, navigate)
      })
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

  // Goal continuation is optional: a profile without the goal plugin simply has
  // no automatic rounds to wait for. The live activation is process-local and
  // therefore read through the goal Remote rather than the durable projection.
  const goals = ((): NotifierGoalActivity | undefined => {
    const remote = remoteService<{
      get(sessionId: string): Promise<{ ok: boolean; value?: GoalActivationRef }>
    }>(ctx, 'remote:goals')
    const on = ctx.remote.$on?.bind(ctx.remote)
    if (remote === undefined || typeof remote.get !== 'function' || on === undefined) return undefined
    return {
      read: async (sessionId) => {
        try {
          const result = await remote.get(sessionId)
          return result?.ok === true ? result.value : undefined
        } catch {
          return undefined
        }
      },
      subscribe: listener => on('goal/activation-changed', (payload: unknown) => {
        if (payload === null || typeof payload !== 'object') return
        const event = payload as { sessionId?: unknown; goal?: unknown }
        if (typeof event.sessionId !== 'string') return
        const raw = event.goal
        if (raw === null || typeof raw !== 'object') {
          listener({ sessionId: event.sessionId })
          return
        }
        const goal = raw as { id?: unknown; revision?: unknown; activation?: unknown }
        if (typeof goal.id !== 'string' || typeof goal.revision !== 'number' ||
          (goal.activation !== 'armed' && goal.activation !== 'disarmed')) return
        listener({
          sessionId: event.sessionId,
          goal: { id: goal.id, revision: goal.revision, activation: goal.activation },
        })
      }),
    }
  })()

  const store = new NotifierStore({
    status: ctx.uiSession.sessionStatus, sessions: ctx.sessions, settings, channels, env,
    ...(goals === undefined ? {} : { goals }),
  })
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
