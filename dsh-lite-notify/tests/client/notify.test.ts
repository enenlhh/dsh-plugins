import assert from 'node:assert/strict'
import test from 'node:test'

import { chimeKindFor, notificationBody, sendTest, withTimeout } from '../../src/client/notify.ts'

const t = (key: string) => `#${key}`

test('completed maps to the done chime; waiting maps to the alert', () => {
  assert.equal(chimeKindFor('completed'), 'done')
  assert.equal(chimeKindFor('failed'), 'alert')
  assert.equal(chimeKindFor('approval'), 'alert')
  assert.equal(chimeKindFor('question'), 'alert')
})

test('the body joins session title and workspace, with an untitled fallback', () => {
  assert.equal(notificationBody(t, { kind: 'completed', sessionId: 's', title: '重构登录', workspace: 'repo' }), '重构登录 · repo')
  assert.equal(notificationBody(t, { kind: 'completed', sessionId: 's', title: '', workspace: 'repo' }), '#untitled · repo')
  assert.equal(notificationBody(t, { kind: 'completed', sessionId: 's', title: '重构登录' }), '重构登录')
  assert.equal(notificationBody(t, { kind: 'completed', sessionId: 's', title: '重构登录', workspace: '' }), '重构登录')
})

test('the body appends the other-waiting count when present', () => {
  assert.equal(
    notificationBody(t, { kind: 'approval', sessionId: 's', title: '重构登录', waitingOthers: 2 }),
    '重构登录 · #waitingOthers',
  )
})

test('a non-empty preview replaces the session name and workspace', () => {
  assert.equal(
    notificationBody(t, { kind: 'completed', sessionId: 's', title: '重构登录', workspace: 'repo', preview: '已把登录逻辑改为统一会话管理。' }),
    '已把登录逻辑改为统一会话管理。',
  )
  assert.equal(
    notificationBody(t, { kind: 'completed', sessionId: 's', title: '重构登录', preview: '' }),
    '重构登录',
  )
})

test('withTimeout resolves the value or undefined on timeout', async () => {
  assert.equal(await withTimeout(Promise.resolve('ok'), 100), 'ok')
  assert.equal(await withTimeout(new Promise<never>(() => {}), 10), undefined)
  assert.equal(await withTimeout(Promise.reject(new Error('x')), 10), undefined)
})

test('sendTest reports both channels honestly without an audio or notification API', () => {
  const report = sendTest(t)
  assert.equal(report.notification, false)
  assert.equal(report.chime, false)
})
