/* global BigInt */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const o = require('./observability');
const { render: traceText } = require('../scripts/ai-trace.cjs');
const { render: costText } = require('../scripts/ai-cost.cjs');

const now = new Date('2026-12-27T10:07:00.000Z');
const budget = (over = {}) => ({
  environment: 'production',
  configured: true,
  runtimeEnabled: true,
  admissionEnabled: true,
  dispatchEnabled: true,
  policyVersion: 13,
  providerConfigId: 'gemini-production-v1',
  maxCostMicros: 1500,
  day: {
    windowStart: '2026-12-27T00:00:00.000Z',
    windowEnd: '2026-12-28T00:00:00.000Z',
    limitMicros: '50000',
    spentMicros: '1000',
    reservedMicros: '0',
    committedMicros: '1000',
    committedPercent: 2,
  },
  month: {
    windowStart: '2026-12-01T00:00:00.000Z',
    windowEnd: '2027-01-01T00:00:00.000Z',
    limitMicros: '100000',
    spentMicros: '1000',
    reservedMicros: '0',
    committedMicros: '1000',
    committedPercent: 1,
  },
  ...over,
});
const quiet = (over = {}) => ({
  budget: budget(),
  calls: { received5m: 0, failed5m: 0, unknown15m: 0, unknownLast3: 0, finishedToday: 0 },
  queue: { stale: 0, oldestMs: 0 },
  costCapExceeded: { count: 0, last: null },
  ...over,
});
const withDay = (committed, limit = '50000') => {
  const pct = Math.floor(Number((BigInt(committed) * 10000n) / BigInt(limit))) / 100;
  return quiet({
    budget: budget({
      day: {
        ...budget().day,
        limitMicros: limit,
        spentMicros: committed,
        committedMicros: committed,
        committedPercent: pct,
      },
    }),
  });
};
const codes = (signals) => o.evaluateAlerts(signals, { now }).map((a) => a.code);

test('error codes are logged only when they are our own codes', () => {
  assert.equal(o.safeCode({ code: 'AI_LEASE_LOST' }), 'AI_LEASE_LOST');
  assert.equal(o.safeCode(new Error('AI_RECEIPT_MISSING')), 'AI_RECEIPT_MISSING');
  assert.equal(
    o.safeCode(new Error('connect ECONNREFUSED 10.0.0.1:5432 password=x')),
    'UNEXPECTED_ERROR'
  );
  assert.equal(o.safeCode({ code: 'P2024' }), 'P2024');
  assert.equal(o.safeCode({ code: 'bad code' }), 'UNEXPECTED_ERROR');
  assert.equal(o.safeCode(null), 'UNEXPECTED_ERROR');
});

test('version tags keep short server strings only', () => {
  assert.deepEqual(
    o.versionTags({
      promptVersion: 'gemini-r1-v9',
      modelVersion: 'm',
      nested: { a: 1 },
      long: 'x'.repeat(81),
      'bad key': 'v',
      count: 3,
    }),
    { promptVersion: 'gemini-r1-v9', modelVersion: 'm' }
  );
  assert.deepEqual(o.versionTags(null), {});
});

test('a quiet system raises no alert', () => {
  assert.deepEqual(codes(quiet()), []);
});

test('budget alerts report the highest level crossed, once per window', () => {
  assert.deepEqual(codes(withDay('24999')), []);
  assert.deepEqual(codes(withDay('25000')), ['AI_BUDGET_DAY_50']);
  assert.deepEqual(codes(withDay('40000')), ['AI_BUDGET_DAY_80']);
  assert.deepEqual(codes(withDay('50000')), ['AI_BUDGET_DAY_100']);
  assert.deepEqual(codes(withDay('50001')), ['AI_BUDGET_DAY_OVER_CAP']);
  const [eighty] = o.evaluateAlerts(withDay('40000'), { now });
  assert.equal(eighty.severity, 'SEV2');
  assert.equal(eighty.key, 'production:AI_BUDGET_DAY_80:2026-12-27T00:00:00.000Z');
  assert.equal(o.evaluateAlerts(withDay('25000'), { now })[0].severity, 'SEV3');
  assert.equal(o.evaluateAlerts(withDay('50001'), { now })[0].severity, 'SEV1');
  const month = quiet({
    budget: budget({
      month: { ...budget().month, committedMicros: '90000', committedPercent: 90 },
    }),
  });
  assert.deepEqual(codes(month), ['AI_BUDGET_MONTH_80']);
});

test('no budget limit means no budget alert', () => {
  const none = quiet({
    budget: budget({
      configured: false,
      day: { ...budget().day, limitMicros: null, committedPercent: null },
      month: { ...budget().month, limitMicros: null, committedPercent: null },
    }),
  });
  assert.deepEqual(codes(none), []);
});

test('provider, unknown outcome, queue, cost cap and kill switch rules', () => {
  const calls = (over) => quiet({ calls: { ...quiet().calls, ...over } });
  assert.deepEqual(codes(calls({ failed5m: 2, received5m: 2 })), []);
  assert.deepEqual(codes(calls({ failed5m: 3, received5m: 4 })), ['AI_PROVIDER_FAILURES']);
  assert.deepEqual(codes(calls({ unknown15m: 3 })), ['AI_UNKNOWN_OUTCOMES']);
  assert.deepEqual(codes(calls({ unknown15m: 3, unknownLast3: 3 })), ['AI_UNKNOWN_OUTCOMES']);
  assert.deepEqual(codes(quiet({ queue: { stale: 1, oldestMs: 9000 } })), ['AI_QUEUE_STALE']);
  const cap = o.evaluateAlerts(
    quiet({ costCapExceeded: { count: 1, last: '2026-12-27T10:00:00.000Z' } }),
    { now }
  );
  assert.deepEqual(
    cap.map((a) => [a.code, a.severity]),
    [['AI_COST_CAP_EXCEEDED', 'SEV1']]
  );
  const off = o.evaluateAlerts(
    quiet({ budget: budget({ dispatchEnabled: false, policyVersion: 14 }) }),
    { now }
  );
  assert.deepEqual(
    off.map((a) => [a.code, a.key]),
    [['AI_KILL_SWITCH_OFF', 'production:AI_KILL_SWITCH_OFF:true:14']]
  );
  // The process-level switch counts even when the policy flags are still on.
  const runtimeOff = o.evaluateAlerts(quiet({ budget: budget({ runtimeEnabled: false }) }), {
    now,
  });
  assert.deepEqual(
    runtimeOff.map((a) => [a.code, a.values.runtimeEnabled]),
    [['AI_KILL_SWITCH_OFF', false]]
  );
  assert.deepEqual(codes(quiet({ budget: budget({ runtimeEnabled: null }) })), []);
  // Same condition, same 5-minute window: same key, so it is sent once.
  const first = o.evaluateAlerts(calls({ failed5m: 3 }), { now })[0].key;
  const later = o.evaluateAlerts(calls({ failed5m: 5 }), {
    now: new Date(+now + 2 * 60000),
  })[0].key;
  const next = o.evaluateAlerts(calls({ failed5m: 5 }), {
    now: new Date(+now + 4 * 60000),
  })[0].key;
  assert.equal(first, later);
  assert.notEqual(first, next);
});

test('thresholds can be tuned without code changes', () => {
  const signals = quiet({ calls: { ...quiet().calls, failed5m: 1 } });
  assert.deepEqual(
    o.evaluateAlerts(signals, { now, thresholds: { providerFailures5m: 1 } }).map((a) => a.code),
    ['AI_PROVIDER_FAILURES']
  );
});

test('alerter sends each key once, redacts secrets and never logs the webhook address', async () => {
  const lines = [];
  const posts = [];
  const webhook = 'https://hooks.example.invalid/services/T000/B000/secret-token-value';
  const sink = o.alerter({
    redactionValues: ['synthetic-server-secret-value-0001'],
    webhookUrl: webhook,
    log: (line) => lines.push(line),
    fetchImpl: async (url, init) => {
      posts.push({ url: String(url), body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
  });
  assert.equal(sink.webhookEnabled, true);
  const alert = {
    code: 'AI_PROVIDER_FAILURES',
    severity: 'SEV2',
    environment: 'production',
    key: 'k1',
    values: { failed5m: 3, note: 'synthetic-server-secret-value-0001' },
  };
  assert.equal((await sink.send([alert, alert])).length, 1);
  assert.equal((await sink.send([alert])).length, 0);
  assert.equal(lines.length, 1);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, webhook);
  assert.match(posts[0].body.text, /^\[SEV2\] AI_PROVIDER_FAILURES \(production\) failed5m=3/);
  assert.equal(posts[0].body.content, posts[0].body.text);
  const everything = JSON.stringify({ lines, bodies: posts.map((p) => p.body) });
  assert.doesNotMatch(everything, /synthetic-server-secret/);
  assert.doesNotMatch(JSON.stringify(lines), /hooks\.example|secret-token-value/);
  assert.equal(lines[0].event, 'ai.alert');
});

test('webhook must be https without credentials; failures are logged without the address', async () => {
  for (const bad of [
    'http://hooks.example.invalid/x',
    'https://u:p@hooks.example.invalid/x',
    'nope',
  ]) {
    const lines = [];
    const sink = o.alerter({
      webhookUrl: bad,
      log: (line) => lines.push(line),
      fetchImpl: () => assert.fail(),
    });
    assert.equal(sink.webhookEnabled, false);
    assert.deepEqual(lines, [{ event: 'ai.alert.webhook_invalid' }]);
    await sink.send([
      { code: 'AI_QUEUE_STALE', severity: 'SEV2', environment: 'e', key: 'k', values: {} },
    ]);
    assert.equal(lines.length, 2);
  }
  const lines = [];
  const sink = o.alerter({
    webhookUrl: 'https://hooks.example.invalid/secret',
    log: (line) => lines.push(line),
    fetchImpl: async () => {
      throw new Error('getaddrinfo ENOTFOUND hooks.example.invalid/secret');
    },
  });
  await sink.send([
    { code: 'AI_QUEUE_STALE', severity: 'SEV2', environment: 'e', key: 'k', values: {} },
  ]);
  assert.deepEqual(lines.at(-1), { event: 'ai.alert.webhook_failed', status: null });
  assert.doesNotMatch(JSON.stringify(lines), /hooks\.example/);
});

test('alerter forgets the oldest keys beyond its limit', async () => {
  const sink = o.alerter({ log: () => {}, maxKeys: 2 });
  const a = (key) => ({
    code: 'AI_QUEUE_STALE',
    severity: 'SEV2',
    environment: 'e',
    key,
    values: {},
  });
  await sink.send([a('1'), a('2'), a('3')]);
  assert.equal((await sink.send([a('1')])).length, 1);
  assert.equal((await sink.send([a('3')])).length, 0);
});

const trace = {
  requestId: '11111111-1111-4111-8111-111111111111',
  status: 'COMPLETED',
  errorCode: null,
  intent: 'NEXT_STEP',
  responseMode: 'LLM',
  hintLevel: 1,
  sourceProvenance: 'ATTEMPT',
  progressPhase: null,
  labId: 4,
  role: 'STUDENT',
  versions: { promptVersion: 'gemini-r1-v9', modelVersion: 'gemini-3.5-flash-lite' },
  recoveryEpoch: 'epoch',
  workerId: 'worker_1',
  leaseVersion: 1,
  maxCostMicros: '1500',
  contentPurged: false,
  times: {
    createdAt: '2026-12-27T10:00:00.000Z',
    startedAt: '2026-12-27T10:00:01.000Z',
    finishedAt: '2026-12-27T10:00:04.000Z',
    deadlineAt: '2026-12-27T10:01:00.000Z',
    queueMs: 1000,
    totalMs: 4000,
  },
  calls: [
    {
      callId: '22222222-2222-4222-8222-222222222222',
      step: 0,
      state: 'RECEIVED',
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      priceVersion: 'p1',
      providerRequestId: 'prov-1',
      finishReason: 'STOP',
      suppressionReason: null,
      tokens: { input: 900, output: 120, reasoning: 0 },
      usageStatus: 'FINAL',
      costMicros: '138',
      maxCostMicros: '1500',
      createdAt: '2026-12-27T10:00:01.000Z',
      dispatchedAt: '2026-12-27T10:00:01.500Z',
      receivedAt: '2026-12-27T10:00:03.500Z',
      providerMs: 2000,
    },
  ],
  reservations: [
    {
      scope: 'GLOBAL_DAY',
      status: 'SETTLED',
      units: 0,
      reservedMicros: '1500',
      settledMicros: '138',
      settledAt: null,
    },
  ],
  events: [{ type: 'AI_REQUEST_QUEUED', at: '2026-12-27T10:00:00.000Z' }],
};

test('outcome line is flat, keyed by request and call, with no content fields', () => {
  const line = o.outcomeLine(trace, { workerId: 'worker_2', tickMs: 3100 });
  assert.equal(line.event, 'ai.request.outcome');
  assert.equal(line.requestId, trace.requestId);
  assert.equal(line.callId, trace.calls[0].callId);
  assert.equal(line.workerId, 'worker_2');
  assert.equal(line.costMicros, '138');
  assert.equal(line.providerMs, 2000);
  assert.equal(line.tickMs, 3100);
  assert.ok(Object.values(line).every((v) => v === null || typeof v !== 'object'));
  for (const forbidden of [
    'userId',
    'attemptId',
    'conversationId',
    'snapshot',
    'message',
    'output',
  ])
    assert.equal(forbidden in line, false);
  const empty = o.outcomeLine({ ...trace, calls: [] });
  assert.equal(empty.callId, null);
  assert.equal(empty.workerId, 'worker_1');
  assert.equal('tickMs' in empty, false);
});

test('trace and cost reject bad input before touching the database', async () => {
  const db = new Proxy({}, { get: () => assert.fail('database must not be used') });
  await assert.rejects(o.traceRequest(db, 'not-a-uuid'), { code: 'AI_INVALID_REQUEST' });
  await assert.rejects(o.traceRequest(db, null), { code: 'AI_INVALID_REQUEST' });
  await assert.rejects(o.costReport(db, { environment: '', days: 7 }), {
    code: 'AI_INVALID_REQUEST',
  });
  await assert.rejects(o.costReport(db, { environment: 'production', days: 0 }), {
    code: 'AI_INVALID_REQUEST',
  });
  await assert.rejects(o.costReport(db, { environment: 'production', days: 1.5 }), {
    code: 'AI_INVALID_REQUEST',
  });
});

test('operator CLIs render a trace and a cost report', () => {
  const text = traceText(trace);
  assert.match(text, /COMPLETED/);
  assert.match(text, /138 micro-USD/);
  assert.match(text, /AI_REQUEST_QUEUED/);
  const zero = {
    calls: 0,
    failed: 0,
    unknown: 0,
    unresolved: 0,
    costMicros: '0',
    unresolvedHoldMicros: '0',
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };
  const report = costText({
    window: { days: 7, environment: 'production' },
    budget: budget({ dispatchEnabled: false }),
    total: zero,
    byModel: [
      { ...zero, provider: 'gemini', model: 'm', priceVersion: 'p1', calls: 2, costMicros: '276' },
    ],
    byGroup: [],
  });
  assert.match(report, /gọi AI TẮT/);
  assert.match(report, /gemini\/m \(p1\)/);
  assert.match(report, /không có lượt gọi/);
});
