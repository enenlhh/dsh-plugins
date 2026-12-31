/**
 * Delivery channels for one notifier event: the system notification (Web
 * Notification API, which the Desktop shell and every modern browser provide)
 * plus the chime choice. Clicking the notification focuses the window.
 */
import { playChime, type ChimeKind } from './audio.ts'
import type { Translate } from './types.ts'

export interface NotifierDispatch {
  readonly kind: string
  readonly sessionId: string
  readonly title: string
  readonly workspace?: string
  /** The reply preview (turnOutline) when the body mode asks for it. */
  readonly preview?: string
  /** Carried so the delivery layer can fetch an AI summary before notifying. */
  readonly bodyMode?: string
  /** Other sessions from the same burst that are still waiting for the user. */
  readonly waitingOthers?: number
}

export type NotificationPermissionState = 'default' | 'granted' | 'denied' | 'unsupported'

const LABEL_KEYS: Readonly<Record<string, string>> = {
  completed: 'eventCompleted',
  failed: 'eventFailed',
  approval: 'eventApproval',
  question: 'eventNeedsYou',
  'plan-review': 'eventNeedsYou',
  pending: 'eventNeedsYou',
  test: 'testTitle',
}

/** "Done" gets the rising chime; everything that needs the user gets the alert. */
export function chimeKindFor(kind: string): ChimeKind {
  return kind === 'completed' ? 'done' : 'alert'
}

export function notificationPermission(): NotificationPermissionState {
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (typeof Notification === 'undefined') return 'unsupported'
  try {
    return await Notification.requestPermission()
  } catch {
    return Notification.permission
  }
}

/** One body line per fact, joined with `·`; an empty session title falls back. */
export function notificationBody(t: Translate, dispatch: NotifierDispatch): string {
  // A non-empty preview is the primary body line and replaces name + workspace.
  const primary = dispatch.preview !== undefined && dispatch.preview !== ''
    ? dispatch.preview
    : dispatch.title === '' ? t('untitled') : dispatch.title
  const parts = [primary, dispatch.preview !== undefined && dispatch.preview !== '' ? undefined : dispatch.workspace]
    .filter(part => typeof part === 'string' && part !== '')
  if (dispatch.waitingOthers !== undefined && dispatch.waitingOthers > 0) {
    parts.push(t('waitingOthers', { n: dispatch.waitingOthers }))
  }
  return parts.join(' · ')
}

/** Resolve to the value, or `undefined` on timeout/error. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), ms)
    void promise.then(
      value => { clearTimeout(timer); resolve(value) },
      () => { clearTimeout(timer); resolve(undefined) },
    )
  })
}

/** Post one system notification; reports whether it actually went out. */
function postNotification(t: Translate, labelKey: string, body: string, onClick?: () => void): boolean {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
  try {
    const notification = new Notification(t(labelKey), { body, tag: 'dsh-lite-notify' })
    notification.onclick = () => {
      notification.close()
      onClick?.()
      try { window.focus() } catch { /* a blocked focus must not throw into the turn */ }
    }
    return true
  } catch {
    // A failed notification must not break the agent run.
    return false
  }
}

/** Best-effort system notification for a real notifier event. */
export function showNotification(t: Translate, dispatch: NotifierDispatch, navigate?: (sessionId: string) => void): void {
  const labelKey = LABEL_KEYS[dispatch.kind] ?? 'eventNeedsYou'
  const onClick = dispatch.kind === 'test' ? undefined : () => { navigate?.(dispatch.sessionId) }
  postNotification(t, labelKey, notificationBody(t, dispatch), onClick)
}

export interface TestReport {
  /** Whether the test system notification was actually posted. */
  readonly notification: boolean
  /** Whether the done chime was actually scheduled by the audio API. */
  readonly chime: boolean
}

/** Settings-page test: exercises chime and notification regardless of gates. */
export function sendTest(t: Translate): TestReport {
  const chime = playChime('done')
  const notification = postNotification(t, 'testTitle', t('testBody'))
  return { notification, chime }
}

/** Settings-page preview of the alert tone used by waiting-for-you events. */
export function previewAlertChime(): boolean {
  return playChime('alert')
}
