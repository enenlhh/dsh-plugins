import test from 'node:test'
import assert from 'node:assert/strict'

import { withCredentialFallback } from '../../src/host/credential-fallback.ts'
import type { CredentialLookup } from '../../src/host/credentials.ts'

function platformLookup(answer: { value?: string; source?: string; throwError?: boolean } = {}): CredentialLookup {
  return {
    resolve: async () => {
      if (answer.throwError === true) throw new Error('platform credential service failed')
      return answer.value === undefined ? undefined : { value: answer.value, source: answer.source ?? 'file' }
    },
    describe: async () => {
      if (answer.throwError === true) throw new Error('platform credential service failed')
      return answer.value === undefined
        ? { configured: false, writable: true }
        : { configured: true, source: answer.source ?? 'file', writable: true }
    },
  }
}

test('a normal platform credential value always wins over the environment', async () => {
  const lookup = withCredentialFallback(platformLookup({ value: 'sk-platform', source: 'file' }), {
    environment: { DEEPSEEK_API_KEY: 'sk-env' },
  })
  assert.deepEqual(await lookup.resolve('DEEPSEEK_API_KEY'), { value: 'sk-platform', source: 'file' })
})

test('a normal platform "not configured" answer is authoritative and never overridden by env', async () => {
  const lookup = withCredentialFallback(platformLookup(), {
    environment: { DEEPSEEK_API_KEY: 'sk-env-should-not-leak' },
  })

  assert.equal(await lookup.resolve('DEEPSEEK_API_KEY'), undefined)
  assert.deepEqual(await lookup.describe('DEEPSEEK_API_KEY'), { configured: false, writable: true })
})

test('environment fallback runs only when the platform service throws', async () => {
  const lookup = withCredentialFallback(platformLookup({ throwError: true }), {
    environment: { DEEPSEEK_API_KEY: '  sk-env-direct  ' },
  })

  assert.deepEqual(await lookup.resolve('DEEPSEEK_API_KEY'), { value: 'sk-env-direct', source: 'env (direct)' })
  assert.deepEqual(await lookup.describe('DEEPSEEK_API_KEY'), {
    configured: true,
    source: 'env (direct)',
    writable: false,
  })
})

test('environment fallback ignores empty and whitespace-only values', async () => {
  for (const value of ['', '   ', '\t\n']) {
    const lookup = withCredentialFallback(platformLookup({ throwError: true }), {
      environment: { DEEPSEEK_API_KEY: value },
    })
    assert.equal(await lookup.resolve('DEEPSEEK_API_KEY'), undefined)
    assert.deepEqual(await lookup.describe('DEEPSEEK_API_KEY'), { configured: false, writable: false })
  }
})

test('environment fallback is never configured when env has no entry', async () => {
  const lookup = withCredentialFallback(platformLookup({ throwError: true }), { environment: {} })
  assert.equal(await lookup.resolve('DEEPSEEK_API_KEY'), undefined)
  assert.equal((await lookup.describe('DEEPSEEK_API_KEY')).configured, false)
})
