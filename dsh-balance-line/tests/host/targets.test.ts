import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CONFIG, normalizeConfig, suggestSourceId } from '../../src/shared/config.ts'
import { ALL_SOURCES, findSource } from '../../src/host/sources/index.ts'
import { resolveTargets, targetKey } from '../../src/host/targets.ts'

test('the source registry exposes every shipped source by id', () => {
  assert.deepEqual(
    ALL_SOURCES.map(source => source.id).sort(),
    ['deepseek', 'kimi', 'mimo', 'minimax', 'newapi', 'openai', 'opencode', 'openrouter', 'siliconflow', 'stepfun', 'sub2api', 'volcengine', 'zai'],
  )
  assert.equal(findSource('zai')?.displayName, 'z.ai / GLM')
  assert.equal(findSource('opencode')?.displayName, 'OpenCode Zen Go')
  assert.equal(findSource('volcengine')?.displayName, 'Volcengine 火山引擎')
  assert.equal(findSource('openrouter')?.displayName, 'OpenRouter')
  assert.equal(findSource('nope'), undefined)
})

test('default config carries no provider overrides and keeps the documented refresh and display defaults', () => {
  assert.deepEqual(DEFAULT_CONFIG.providers, {})
  assert.deepEqual(DEFAULT_CONFIG.order, [])
  assert.equal(DEFAULT_CONFIG.refresh.intervalMinutes, 5)
  assert.equal(DEFAULT_CONFIG.refresh.turnEndDelayMs, 2000)
  assert.equal(DEFAULT_CONFIG.refresh.minIntervalSeconds, 60)
  assert.equal(DEFAULT_CONFIG.display.thresholdWarnPercent, 80)
  assert.equal(DEFAULT_CONFIG.display.thresholdCriticalPercent, 95)
  assert.equal(DEFAULT_CONFIG.display.progressBar, true)
})

test('suggestSourceId recognises the provider ids people actually configure', () => {
  assert.equal(suggestSourceId('deepseek-official'), 'deepseek')
  assert.equal(suggestSourceId('deepseek'), 'deepseek')
  assert.equal(suggestSourceId('zai'), 'zai')
  assert.equal(suggestSourceId('bigmodel'), 'zai')
  assert.equal(suggestSourceId('zhipu'), 'zai')
  assert.equal(suggestSourceId('glm-coding-plan'), 'zai')
  assert.equal(suggestSourceId('kimi'), 'kimi')
  assert.equal(suggestSourceId('moonshot'), 'kimi')
  assert.equal(suggestSourceId('kimi-code'), 'kimi')
  assert.equal(suggestSourceId('sub2api'), 'sub2api')
  assert.equal(suggestSourceId('openrouter'), 'openrouter')
  assert.equal(suggestSourceId('openrouter-free'), 'openrouter')
  // The gateway owns the credits balance even when its route id names a model vendor.
  assert.equal(suggestSourceId('openrouter-deepseek'), 'openrouter')
  assert.equal(suggestSourceId('opencode-go'), 'opencode')
  assert.equal(suggestSourceId('opencode-go-deepseek'), 'opencode')
  assert.equal(suggestSourceId('opencode'), 'opencode')
  // A self-hosted gateway that merely relays OpenCode models stays a gateway:
  // the sub2api hint is checked before opencode on purpose.
  assert.equal(suggestSourceId('sub2api-opencode'), 'sub2api')
  // Model/vendor names behind a gateway do not identify its billing source.
  assert.equal(suggestSourceId('sub2api-glm'), 'sub2api')
  assert.equal(suggestSourceId('sub2api-kimi'), 'sub2api')
  assert.equal(suggestSourceId('sub2api-deepseek'), 'sub2api')
  assert.equal(suggestSourceId('my-relay'), undefined)
})

test('suggestSourceId routes exact Volcengine ids and official hosts to its balance, never broad Doubao names', () => {
  assert.equal(suggestSourceId('volces'), 'volcengine')
  assert.equal(suggestSourceId('volcengine'), 'volcengine')
  assert.equal(suggestSourceId('VOLCES'), 'volcengine')
  assert.equal(suggestSourceId('doubao'), undefined)
  assert.equal(suggestSourceId('doubao-seed-evolving'), undefined)
  assert.equal(suggestSourceId('doubao-relay', 'https://relay.example/v1'), undefined)
  assert.equal(suggestSourceId('ark', 'https://ark.cn-beijing.volces.com/api/v3'), 'volcengine')
  assert.equal(suggestSourceId('doubao', 'https://ark.cn-beijing.volces.com/api/v3'), 'volcengine')
  assert.equal(suggestSourceId('billing', 'https://billing.volcengineapi.com'), 'volcengine')
})

test('suggestSourceId falls back to the endpoint host when the provider id says nothing', () => {
  assert.equal(suggestSourceId('my-relay', 'https://api.deepseek.com/v1'), 'deepseek')
  assert.equal(suggestSourceId('my-relay', 'https://open.bigmodel.cn/api/paas/v4'), 'zai')
  assert.equal(suggestSourceId('my-relay', 'https://api.kimi.com/coding/v1'), 'kimi')
  assert.equal(suggestSourceId('my-relay', 'https://api.moonshot.cn/v1'), 'kimi')
  assert.equal(suggestSourceId('my-relay', 'https://opencode.ai/zen/go/v1'), 'opencode')
  assert.equal(suggestSourceId('my-relay', 'https://openrouter.ai/api/v1'), 'openrouter')
  assert.equal(suggestSourceId('my-relay', 'https://opencode.ai'), 'opencode')
  assert.equal(suggestSourceId('my-relay', 'https://gw.example.com'), undefined)
  assert.equal(suggestSourceId('my-relay', 'https://demo.sub2api.org'), 'sub2api')
  assert.equal(suggestSourceId('my-relay', 'not a url'), undefined)
})

test('both OpenCode Go routes collapse into one coding-plan target', () => {
  const config = normalizeConfig({
    providers: { 'opencode-go': {}, 'opencode-go-deepseek': {} },
  })
  const targets = resolveTargets(config, {
    providers: ['opencode-go', 'opencode-go-deepseek'],
    endpointHints: { 'opencode-go-deepseek': 'https://opencode.ai/zen/go/v1' },
  })

  // Account-level: the built-in route and the custom DeepSeek route are one account.
  assert.equal(targets.length, 1)
  assert.equal(targets[0]?.key, 'opencode:coding-plan')
  assert.equal(targets[0]?.sourceId, 'opencode')
  assert.equal(targets[0]?.mode, 'coding-plan')
  // Only the origin is kept, whatever the winning route declared.
  assert.ok(
    targets[0]?.baseUrl === undefined || targets[0]?.baseUrl === 'https://opencode.ai',
    `unexpected baseUrl ${targets[0]?.baseUrl}`,
  )
})

test('targetKey is stable and per source+mode', () => {
  assert.equal(targetKey('deepseek', 'api'), 'deepseek:api')
  assert.equal(targetKey('kimi', 'coding-plan'), 'kimi:coding-plan')
})

test('resolveTargets skips hidden providers, unknown sources and unsupported modes', () => {
  const targets = resolveTargets(
    normalizeConfig({
      providers: {
        'deepseek-official': { mode: 'api', sourceId: 'deepseek' },
        zai: { mode: 'hidden', sourceId: 'zai' },
        kimi: { mode: 'coding-plan', sourceId: 'kimi' },
        x: { mode: 'api' },
        ghost: { mode: 'api', sourceId: 'ghost-source' },
      },
    }),
  )

  assert.deepEqual(targets, [
    { key: 'deepseek:api', sourceId: 'deepseek', provider: 'deepseek-official', mode: 'api' },
    { key: 'kimi:coding-plan', sourceId: 'kimi', provider: 'kimi', mode: 'coding-plan' },
  ])
})

test('resolveTargets refuses a mode the source cannot serve', () => {
  // DeepSeek has no coding plan; asking for one must not create a pollable target.
  const targets = resolveTargets(
    normalizeConfig({ providers: { 'deepseek-official': { mode: 'coding-plan', sourceId: 'deepseek' } } }),
  )

  assert.deepEqual(targets, [])
})

test('resolveTargets carries the endpoint a provider declares', () => {
  // Provider-shaped config, so the declared endpoint has somewhere to land.
  const config = normalizeConfig({ providers: { 'zai-cn': { mode: 'coding-plan' } } })
  const targets = resolveTargets(config, {
    endpointHints: { 'zai-cn': 'https://api.z.ai/api/paas/v4' },
  })

  assert.deepEqual(targets, [
    { key: 'zai:coding-plan', sourceId: 'zai', provider: 'zai-cn', mode: 'coding-plan', baseUrl: 'https://api.z.ai' },
  ])
})

test('a provider DSH no longer has is not polled, though its stored mode is kept', () => {
  // The stored entry survives (so the mode returns with the provider), but the host
  // must not keep asking an account no DSH provider maps to any more.
  const config = normalizeConfig({
    providers: { ghost: { mode: 'coding-plan', sourceId: 'zai' } },
  })
  const targets = resolveTargets(config, { providers: ['deepseek-official'] })

  assert.deepEqual(targets.map(target => target.key), ['deepseek:api'])
})

test('an unknown provider list keeps stored configuration, while a known empty list stops polling', () => {
  const config = normalizeConfig({ providers: { 'zai-cn': { mode: 'coding-plan' } } })

  assert.deepEqual(resolveTargets(config).map(target => target.key), ['zai:coding-plan'])
  assert.deepEqual(resolveTargets(config, { providers: [] }), [])
})

test('resolveTargets deduplicates providers that share one account-level reading', () => {
  const targets = resolveTargets(
    normalizeConfig({
      providers: {
        'deepseek-official': { mode: 'api', sourceId: 'deepseek' },
        'deepseek-relay': { mode: 'api', sourceId: 'deepseek' },
        zai: { mode: 'coding-plan', sourceId: 'zai' },
      },
    }),
  )

  assert.deepEqual(targets.map(target => target.key), ['deepseek:api', 'zai:coding-plan'])
})
