import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { inject } from '../../src/client/index.tsx'

test('client inject declares remote: service keys (remote:models, remote:credentials) and never old dotted keys', () => {
  assert.ok(Array.isArray(inject))
  assert.ok(inject.includes('remote:models'), 'model catalog comes from remote:models on DSH 0.4')
  assert.ok(inject.includes('remote:credentials'), 'key store comes from remote:credentials on DSH 0.4')
  assert.ok(inject.includes('remote'), 'remote transport service required for $mount')
  assert.ok(inject.includes('configForms'))
  assert.ok(!inject.includes('remote.models'))
  assert.ok(!inject.includes('remote.credentials'))

  // `remote:balanceLine` is mounted by this plugin's own apply(); listing it in
  // `inject` would deadlock activation before $mount could run. It is read via
  // ctx.get('remote:balanceLine') instead.
  assert.ok(!inject.includes('remote:balanceLine'), 'self-mounted namespace must not be a static inject dependency')
  const source = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
  assert.match(source, /remoteService<RemoteServiceLike>\(ctx, 'remote:balanceLine'\)/)
  assert.match(source, /remoteService<\{ catalog\(\): Promise<RemoteResult<ModelCatalogLike>> \}>\(ctx, 'remote:models'\)/)
})
