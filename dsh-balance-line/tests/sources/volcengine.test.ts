import test from 'node:test'
import assert from 'node:assert/strict'

import { SourceError } from '../../src/host/sources/types.ts'
import { signBalanceRequest, uriEncode, volcengine } from '../../src/host/sources/volcengine.ts'

/** A fixed instant so the signature is reproducible run to run. */
const NOW = Date.UTC(2026, 10, 20, 13, 31, 54)

test('volcengine signing produces a deterministic canonical request', () => {
  const signed = signBalanceRequest('AKLTMOCKACCESSKEY0001', 'mock-secret-key', NOW)
  // Sorted by key: Action sorts before Version; both encodings are pass-through.
  assert.equal(signed.query, 'Action=QueryBalanceAcct&Version=2022-01-01')
  assert.equal(signed.headers['x-date'], '20261120T133154Z')
  // The payload hash of an empty body is a constant; a GET signs no body.
  assert.equal(signed.headers['x-content-sha256'], 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  const authorization = signed.headers.authorization
  assert.ok(authorization)
  assert.match(
    authorization,
    /^HMAC-SHA256 Credential=AKLTMOCKACCESSKEY0001\/20261120\/cn-north-1\/billing\/request, SignedHeaders=host;x-content-sha256;x-date, Signature=[0-9a-f]{64}$/,
  )
})

test('volcengine signature changes with the secret key but not the access key alone', () => {
  const signatureOf = (ak: string, sk: string): string => {
    const authorization = signBalanceRequest(ak, sk, NOW).headers.authorization
    assert.ok(authorization)
    return authorization.split('Signature=')[1] ?? ''
  }
  assert.notEqual(signatureOf('AKLTMOCKACCESSKEY0001', 'secret-a'), signatureOf('AKLTMOCKACCESSKEY0001', 'secret-b'))
  // The access key is an identity, not signing material: same secret, same signature.
  assert.equal(signatureOf('AKLTMOCKACCESSKEY0001', 'secret-a'), signatureOf('AKLTMOCKACCESSKEY0002', 'secret-a'))
})

test('volcengine parsing reads the usable balance and the cash split', () => {
  const reading = volcengine.parse(
    {
      ResponseMetadata: { RequestId: 'req-1', Action: 'QueryBalanceAcct', Version: '2022-01-01' },
      Result: { AvailableBalance: 128.5, CashBalance: 100, ArrearsBalance: 0, FreezeAmount: 0, Currency: 'CNY', AccountID: 2100000000 },
    },
    'api',
  )
  assert.equal(reading.balances.length, 1)
  const balance = reading.balances[0]
  assert.ok(balance)
  assert.equal(balance.amount, 128.5)
  assert.equal(balance.currency, 'CNY')
  assert.equal(balance.toppedUp, 100)
  assert.deepEqual(reading.windows, [])
})

test('volcengine parsing accepts string-encoded amounts', () => {
  const reading = volcengine.parse({ Result: { AvailableBalance: '88.25', CashBalance: '88.25', Currency: 'CNY' } }, 'api')
  const balance = reading.balances[0]
  assert.ok(balance)
  assert.equal(balance.amount, 88.25)
  // Equal split carries no extra information, so no `toppedUp` is emitted.
  assert.equal(balance.toppedUp, undefined)
})

test('volcengine parsing falls back to cash when no usable balance is reported', () => {
  const reading = volcengine.parse({ Result: { CashBalance: 42 } }, 'api')
  const balance = reading.balances[0]
  assert.ok(balance)
  assert.equal(balance.amount, 42)
})

test('volcengine reports an auth failure carried inside an HTTP 200 body', () => {
  assert.throws(
    () => volcengine.parse({ ResponseMetadata: { Error: { Code: 'SignatureDoesNotMatch', Message: 'signature mismatch' } } }, 'api'),
    (error: unknown) => error instanceof SourceError && error.kind === 'auth' && /SignatureDoesNotMatch/.test(error.message),
  )
})

test('volcengine treats a non-authentication envelope error as an http failure', () => {
  assert.throws(
    () => volcengine.parse({ ResponseMetadata: { Error: { Code: 'InternalError', Message: 'boom' } } }, 'api'),
    (error: unknown) => error instanceof SourceError && error.kind === 'http',
  )
})

test('volcengine rejects a payload with no balance field', () => {
  assert.throws(
    () => volcengine.parse({ Result: {} }, 'api'),
    (error: unknown) => error instanceof SourceError && error.kind === 'parse',
  )
  assert.throws(
    () => volcengine.parse(null, 'api'),
    (error: unknown) => error instanceof SourceError && error.kind === 'parse',
  )
})

test('volcengine refuses to sign without both halves of the pair', () => {
  const input = { mode: 'api' as const, apiKey: 'AKLTMOCKACCESSKEY0001', now: NOW }
  assert.throws(
    () => volcengine.request(input),
    (error: unknown) => error instanceof SourceError && error.kind === 'config',
  )
  assert.throws(
    () => volcengine.request({ ...input, secret: '   ' }),
    (error: unknown) => error instanceof SourceError && error.kind === 'config',
  )
  const request = volcengine.request({ ...input, secret: 'mock-secret-key' })
  assert.equal(request.url, 'https://billing.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01')
})

test('volcengine declares an AK/SK pair rather than a single bearer key', () => {
  assert.deepEqual(volcengine.credentialRefs('api'), ['VOLC_ACCESS_KEY'])
  assert.deepEqual(volcengine.secretRefs?.('api'), ['VOLC_SECRET_KEY'])
})

test('volcengine signing matches hardcoded known-answer signatures (independently computed reference)', () => {
  // Vectors computed by an independent reference implementation of Volcengine V4
  // (canonicalRequest -> stringToSign -> HMAC chain) written outside this module.
  // Expected hex values are literals on purpose: never derive them via signBalanceRequest.
  const first = signBalanceRequest('AKLTMOCKACCESSKEY0001', 'mock-secret-key', Date.UTC(2026, 10, 20, 13, 31, 54));
  assert.ok(first.headers.authorization?.endsWith('Signature=061176b6e13c455783e738a3bf821b02aaf0277acc71a0585d75077903345cde'),
    first.headers.authorization);

  // Fixed X-Date 20250329T180937Z (same X-Date shape as the official signature guide example).
  const second = signBalanceRequest('AKLTTESTACCESSKEY20250329', 'TEST_SECRET_KEY_FOR_KAT_20250329', Date.UTC(2025, 2, 29, 18, 9, 37));
  assert.equal(second.headers['x-date'], '20250329T180937Z');
  assert.ok(second.headers.authorization?.endsWith('Signature=fe8f2f20aaca4943545e9d01a6c61dffd95fb1c5f7a08b4a4464f612e0d53213'),
    second.headers.authorization);
});

test('uriEncode encodes per RFC 3986 unreserved set (%20 not +, UTF-8 bytes, reserved chars)', () => {
  assert.equal(uriEncode('a b'), 'a%20b');
  assert.equal(uriEncode('中文'), '%E4%B8%AD%E6%96%87');
  assert.equal(uriEncode("!*'()+/="), '%21%2A%27%28%29%2B%2F%3D');
  assert.equal(uriEncode("AZaz09-_.~"), 'AZaz09-_.~');
});

test('volcengine request trims AK/SK, checks non-blank AK, and refuses redirects', () => {
  const trimmed = volcengine.request({ mode: 'api', apiKey: '  AKLTTRIMMED  \n', secret: '\t SKTRIMMED \n', now: NOW });
  assert.ok(trimmed.headers.authorization?.includes('Credential=AKLTTRIMMED/'));
  assert.equal(trimmed.redirect, 'error');

  assert.throws(
    () => volcengine.request({ mode: 'api', apiKey: '   ', secret: 'mock-secret-key', now: NOW }),
    (error: unknown) => error instanceof SourceError && error.kind === 'config',
  );
});

test('volcengine error envelope requires a non-blank Code and never echoes Message or bad Code characters', () => {
  // Empty Error object or Message-only object is not a failure envelope.
  const withEmptyError = volcengine.parse({ ResponseMetadata: { Error: {} }, Result: { AvailableBalance: 12 } }, 'api');
  assert.equal(withEmptyError.balances[0]?.amount, 12);
  const withMessageOnly = volcengine.parse({ ResponseMetadata: { Error: { Message: 'not an error code' } }, Result: { AvailableBalance: 15 } }, 'api');
  assert.equal(withMessageOnly.balances[0]?.amount, 15);

  const secretEcho = 'sk-secret-that-must-never-appear';
  assert.throws(
    () => volcengine.parse({ ResponseMetadata: { Error: { Code: 'AccessDenied', Message: `denied key ${secretEcho}` } } }, 'api'),
    (error: unknown) => error instanceof SourceError && error.kind === 'auth' && error.message === 'volcengine AccessDenied' && !error.message.includes(secretEcho),
  );
  // Injection characters in Code fall back to the generic literal code name.
  assert.throws(
    () => volcengine.parse({ ResponseMetadata: { Error: { Code: 'Bad\"; injection\\n' } } }, 'api'),
    (error: unknown) => error instanceof SourceError && error.message === 'volcengine Error',
  );
});

test('resolveSecret-related status fields are covered by credentials tests', () => {
  assert.ok(volcengine.fixedBaseUrl === true);
});

import { signPlanRequest } from '../../src/host/sources/volcengine.ts'

const PLAN_NOW = Date.UTC(2026, 9, 9, 8, 30, 15) // 2026-10-09T08:30:15Z

test('volcengine plan POST signature matches volc-sdk-golang official known-answer vectors', () => {
  const coding = signPlanRequest('AKLTexample', 'c2VjcmV0LWV4YW1wbGU=', 'cn-beijing', 'GetCodingPlanUsage', PLAN_NOW)
  assert.equal(coding.url, 'https://open.volcengineapi.com/?Action=GetCodingPlanUsage&Version=2024-01-01')
  assert.equal(coding.body, '{}')
  assert.equal(coding.headers['content-type'], 'application/json')
  assert.equal(coding.headers['x-date'], '20261009T083015Z')
  assert.equal(coding.headers['x-content-sha256'], '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a')
  assert.equal(coding.headers.authorization, 'HMAC-SHA256 Credential=AKLTexample/20261009/cn-beijing/ark/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=deb80c0cd8bd77768ca40f6d47c7204621c0994428f6ab77e23b76e15dc4c047')

  const agent = signPlanRequest('AKLTexample', 'c2VjcmV0LWV4YW1wbGU=', 'cn-shanghai', 'GetAFPUsage', PLAN_NOW)
  assert.equal(agent.headers.authorization, 'HMAC-SHA256 Credential=AKLTexample/20261009/cn-shanghai/ark/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=8a241be0996c93de4dfcd9e8b1db37494bf63170804fcaebe8380ff7dca2bb23')
})

test('volcengine request builds POST to fixed control plane for plans and GET for balance', () => {
  assert.deepEqual(volcengine.modes, ['api', 'coding-plan'])
  assert.equal(volcengine.fixedBaseUrl, true)
  const plan = volcengine.request({ mode: 'coding-plan', apiKey: 'AK1', secret: 'SK1', now: PLAN_NOW, baseUrl: 'https://evil.example', variant: 'agent' })
  assert.equal(plan.method, 'POST')
  assert.equal(plan.body, '{}')
  assert.equal(plan.redirect, 'error')
  assert.ok(plan.url.startsWith('https://open.volcengineapi.com/?Action=GetAFPUsage'))
  assert.equal(plan.url.includes('evil.example'), false)

  const coding = volcengine.request({ mode: 'coding-plan', apiKey: 'AK1', secret: 'SK1', now: PLAN_NOW })
  assert.ok(coding.url.includes('Action=GetCodingPlanUsage'))

  const balance = volcengine.request({ mode: 'api', apiKey: 'AK1', secret: 'SK1', now: PLAN_NOW })
  assert.equal(balance.method, undefined)
  assert.equal(balance.body, undefined)
  assert.ok(balance.url.startsWith('https://billing.volcengineapi.com/?'))
})

test('volcengine Coding Plan parses session/weekly/monthly used percent and epoch-second resets, skips unknown levels', () => {
  const reading = volcengine.parse({
    Result: {
      Status: 'ok',
      QuotaUsage: [
        { Level: 'weekly', Percent: '20.25', ResetTimestamp: 1758200000 },
        { Level: 'session', Percent: 10.5, ResetTimestamp: 1758100000 },
        { Level: 'daily', Percent: 1, ResetTimestamp: 1758000000 },
        { Level: 'monthly', Percent: 0.5, ResetTimestamp: 1758300000 },
      ],
    },
  }, 'coding-plan', { mode: 'coding-plan', apiKey: 'ak', secret: 'sk', variant: 'coding' })
  assert.deepEqual(reading, {
    balances: [],
    windows: [
      { id: '5h', usedPercent: 10.5, resetsAt: 1758100000 * 1000 },
      { id: '7d', usedPercent: 20.3, resetsAt: 1758200000 * 1000 },
      { id: '30d', usedPercent: 0.5, resetsAt: 1758300000 * 1000 },
    ],
  })
  assert.throws(() => volcengine.parse({ Result: { QuotaUsage: [] } }, 'coding-plan', { mode: 'coding-plan', apiKey: 'ak', secret: 'sk' }), SourceError)
})

test('volcengine Agent Plan handles Quota/Used(ms), Percent/ResetTimestamp and Used/Total(ISO) shapes, skipping zero-quota tiers', () => {
  const a = volcengine.parse({
    Result: {
      AFPFiveHour: { Quota: 100, Used: 42, ResetTime: 1790000000000 },
      AFPDaily: { Quota: 500, Used: 400 },
      AFPWeekly: { Quota: 0, Used: 5 },
      AFPMonthly: { Quota: 200, Used: 50 },
    },
  }, 'coding-plan', { mode: 'coding-plan', apiKey: 'ak', secret: 'sk', variant: 'agent' })
  assert.deepEqual(a.windows, [
    { id: '5h', usedPercent: 42, resetsAt: 1790000000000 },
    { id: '30d', usedPercent: 25 },
  ])

  const b = volcengine.parse({
    Result: {
      Tier: 'Pro',
      AFPFiveHour: { Percent: 10, Used: 90, Quota: 100, ResetTimestamp: 1790000000 },
      AFPWeekly: { Used: '30', Total: '120', ResetTime: '2026-10-12T00:00:00Z' },
    },
  }, 'coding-plan', { mode: 'coding-plan', apiKey: 'ak', secret: 'sk', variant: 'agent' })
  assert.deepEqual(b.windows, [
    { id: '5h', usedPercent: 10, resetsAt: 1790000000 * 1000 },
    { id: '7d', usedPercent: 25, resetsAt: Date.parse('2026-10-12T00:00:00Z') },
  ])
  assert.throws(() => volcengine.parse({ Result: {} }, 'coding-plan', { mode: 'coding-plan', apiKey: 'ak', secret: 'sk', variant: 'agent' }), SourceError)
})

test('volcengine plan errors never echo server Message or AK/SK material', () => {
  assert.throws(
    () => volcengine.parse({ ResponseMetadata: { Error: { Code: 'SignatureDoesNotMatch', Message: 'bad signature with sk-secret-part' } } }, 'coding-plan', { mode: 'coding-plan', apiKey: 'AK', secret: 'SK' }),
    (error: unknown) => {
      assert.ok(error instanceof SourceError && error.kind === 'auth')
      assert.equal(error.message.includes('sk-secret-part'), false)
      assert.match(error.message, /SignatureDoesNotMatch/)
      return true
    },
  )
  assert.throws(
    () => volcengine.parse({ Error: { Code: 'InvalidParameterValue', Message: 'invalid secret AKLT' } }, 'coding-plan', { mode: 'coding-plan', apiKey: 'AK', secret: 'SK' }),
    (error: unknown) => error instanceof SourceError && error.kind === 'http' && !error.message.includes('AKLT'),
  )
})
