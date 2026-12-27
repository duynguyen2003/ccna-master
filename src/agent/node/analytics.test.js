const { test } = require('node:test');
const assert = require('node:assert/strict');
const { schemas, VERSION } = require('@ccna/shared/aiLabContract');
const analytics = require('./analytics');

const secret = 'unit-test-analytics-secret-at-least-32-chars';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('reason codes match the v1 feedback contract', () => {
  const options = schemas.FeedbackRequest.shape.reasonCode.unwrap().options;
  assert.deepEqual([...options].sort(), [...analytics.REASONS].sort());
});

test('actor keys are stable, scoped to the environment and carry no user id', () => {
  const key = analytics.actorKey(secret, 'production', 42);
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.equal(analytics.actorKey(secret, 'production', 42), key);
  assert.notEqual(analytics.actorKey(secret, 'local', 42), key);
  assert.notEqual(analytics.actorKey(secret, 'production', 43), key);
  assert.equal(analytics.actorKey(secret, 'production', null), null);
  assert.equal(analytics.actorKey(secret, 'production', '42'), null);
});

test('derived event ids are valid deterministic UUIDs', () => {
  const id = analytics.derivedEventId(secret, 'viewed', ['local', 1, 'm']);
  assert.match(id, UUID);
  assert.equal(analytics.derivedEventId(secret, 'viewed', ['local', 1, 'm']), id);
  assert.notEqual(analytics.derivedEventId(secret, 'viewed', ['local', 2, 'm']), id);
  assert.notEqual(analytics.derivedEventId(secret, 'panel', ['local', 1, 'm']), id);
});

test('exported properties are allowlisted: text, comments and user ids are dropped', () => {
  const messageId = '6f1c1f9e-2b9a-4b43-9a55-1d5f0a8f8a11';
  const properties = analytics.sanitizeProperties('ai_feedback_recorded', {
    messageId: messageId.toUpperCase(),
    requestId: 'not-a-uuid',
    helpful: false,
    reasonCode: 'TOO_VAGUE',
    comment: 'show running-config password=secret',
    optionalComment: 'x',
    userId: 7,
    prompt: 'private question',
  });
  assert.deepEqual(properties, { messageId, helpful: false, reasonCode: 'TOO_VAGUE' });
  assert.deepEqual(
    analytics.sanitizeProperties('ai_feedback_recorded', { helpful: true, reasonCode: null }),
    { helpful: true, reasonCode: null }
  );
  assert.deepEqual(
    analytics.sanitizeProperties('ai_feedback_recorded', { reasonCode: 'free text' }),
    {}
  );
  assert.deepEqual(
    analytics.sanitizeProperties('ai_panel_opened', { entryPoint: 'Panel <script>' }),
    {}
  );
  assert.equal(analytics.sanitizeProperties('AI_PROVIDER_DISPATCHED', {}), null);
});

test('outbox types map to analytics names; operational types are not analytics', () => {
  assert.equal(analytics.analyticsName('AI_REQUEST_QUEUED'), 'ai_request_accepted');
  assert.equal(analytics.analyticsName('AI_REQUEST_COMPLETED'), 'ai_request_finished');
  assert.equal(analytics.analyticsName('AI_REQUEST_OUTCOME_UNKNOWN'), 'ai_request_finished');
  assert.equal(analytics.analyticsName('AI_REQUEST_REQUEUED'), null);
  assert.equal(analytics.analyticsName('AI_PROVIDER_DISPATCHED'), null);
  assert.equal(analytics.analyticsName('AI_CONVERSATION_RESET'), 'ai_conversation_deleted');
  assert.equal(analytics.analyticsName('LAB_CHECK_TRANSITION'), 'lab_check_transition');
});

test('check transitions report only tasks that changed state', () => {
  const before = {
    checks: [
      { id: 'a', status: 'in_progress', passed: false },
      { id: 'b', status: 'completed', passed: true },
      { id: 'c', status: 'blocked', passed: false },
      { id: 'gone', status: 'not_started', passed: false },
    ],
  };
  const after = {
    checks: [
      { id: 'a', status: 'completed', passed: true },
      { id: 'b', status: 'completed', passed: true },
      { id: 'c', status: 'in_progress', passed: false },
      { id: 'new', status: 'completed', passed: true },
    ],
  };
  assert.deepEqual(analytics.checkTransitions(before, after), [
    { taskId: 'a', from: 'failed', to: 'passed' },
    { taskId: 'c', from: 'blocked', to: 'failed' },
  ]);
  assert.deepEqual(analytics.checkTransitions(null, after), []);
});

test('browser events accept only a type with an entry point or message id', () => {
  const base = { contractVersion: VERSION };
  assert.deepEqual(analytics.parseTrack({ ...base, type: 'ai_panel_opened' }), {
    type: 'ai_panel_opened',
    entryPoint: 'panel',
  });
  assert.deepEqual(
    analytics.parseTrack({ ...base, type: 'ai_panel_opened', entryPoint: 'embedded' }),
    { type: 'ai_panel_opened', entryPoint: 'embedded' }
  );
  const messageId = '6f1c1f9e-2b9a-4b43-9a55-1d5f0a8f8a11';
  assert.deepEqual(analytics.parseTrack({ ...base, type: 'ai_answer_viewed', messageId }), {
    type: 'ai_answer_viewed',
    messageId,
  });
  for (const bad of [
    null,
    [],
    { type: 'ai_panel_opened' },
    { ...base, type: 'ai_request_accepted' },
    { ...base, type: 'ai_panel_opened', text: 'x' },
    { ...base, type: 'ai_panel_opened', entryPoint: 'Bad Entry' },
    { ...base, type: 'ai_panel_opened', messageId },
    { ...base, type: 'ai_answer_viewed' },
    { ...base, type: 'ai_answer_viewed', messageId: 'x' },
    { ...base, type: 'ai_answer_viewed', messageId, entryPoint: 'panel' },
  ])
    assert.throws(() => analytics.parseTrack(bad), { code: 'AI_INVALID_REQUEST' });
});

test('latency buckets', () => {
  assert.equal(analytics.latencyBucket(10), 'lt_5s');
  assert.equal(analytics.latencyBucket(5000), '5_15s');
  assert.equal(analytics.latencyBucket(29999), '15_30s');
  assert.equal(analytics.latencyBucket(45000), '30_60s');
  assert.equal(analytics.latencyBucket(61000), 'gt_60s');
  assert.equal(analytics.latencyBucket(null), undefined);
  assert.equal(analytics.latencyBucket(-1), undefined);
});

test('metrics report sample size, missing data and warnings', () => {
  const metrics = analytics.summarizeMetrics({
    days: 30,
    labId: 3,
    funnel: {
      actors: 4n,
      events: 40n,
      unattributed: 1n,
      attempts: 6n,
      panel: 5n,
      accepted: 4n,
      viewed: 3n,
      recovered: 1n,
      accepted_without_panel: 1n,
      viewed_without_accepted: 0n,
    },
    feedbackRows: [
      { helpful: true, reason: 'NONE', n: 2n },
      { helpful: false, reason: 'TOO_VAGUE', n: 1n },
      { helpful: false, reason: 'STALE', n: 1n },
    ],
    viewedAnswers: 5n,
    outcomeRows: [
      { outcome: 'COMPLETED', n: 4n, fallback: 1n },
      { outcome: 'FAILED', n: 1n, fallback: 0n },
    ],
    outbox: { pending: 2n, failing: 1n, oldest: 900n },
  });
  assert.deepEqual(metrics.sample, { actors: 4, attempts: 6, events: 40 });
  assert.deepEqual(
    metrics.funnel.map((row) => row.attempts),
    [5, 4, 3, 1]
  );
  assert.deepEqual(metrics.feedback, {
    total: 4,
    helpful: 2,
    unhelpful: 2,
    viewedAnswers: 5,
    reasons: { TOO_VAGUE: 1, STALE: 1 },
  });
  assert.deepEqual(metrics.outcomes, { COMPLETED: 4, FAILED: 1, fallback: 1 });
  assert.deepEqual(metrics.warnings, [
    'SMALL_SAMPLE',
    'SMALL_FEEDBACK_SAMPLE',
    'CLIENT_EVENTS_MISSING',
    'UNATTRIBUTED_EVENTS',
    'EXPORT_FAILING',
    'EXPORT_BACKLOG',
  ]);
  const quiet = analytics.summarizeMetrics({
    days: 30,
    labId: null,
    funnel: { attempts: 50n },
    feedbackRows: [{ helpful: true, reason: 'NONE', n: 40n }],
    outbox: { pending: 3n, failing: 0n, oldest: 10n },
  });
  assert.deepEqual(quiet.warnings, []);
});

test('analytics rows are built from ids and codes only', async () => {
  const attemptId = '0b6f3a5e-8a3e-4b8e-9f3c-2b1d7c4e5f60';
  const requestId = '1c7e4b6f-9b4f-4c9f-8a4d-3c2e8d5f6a71';
  const config = { environment: 'test', ownerSecret: secret };
  const tx = {
    $queryRaw: async () => [
      {
        userId: 5,
        attemptId,
        labId: 3,
        intent: 'DIAGNOSE',
        hintLevel: 2,
        contextRevision: 11,
        responseMode: 'DETERMINISTIC',
        latencyMs: 7000n,
      },
    ],
  };
  const finished = await analytics.buildAnalyticsRow(
    tx,
    {
      eventId: '2d8f5c7a-0c5a-4dab-9b5e-4d3f9e6a7b82',
      type: 'AI_REQUEST_COMPLETED',
      version: 1,
      payload: { requestId, answer: 'private answer text' },
    },
    config
  );
  assert.deepEqual(finished, {
    eventId: '2d8f5c7a-0c5a-4dab-9b5e-4d3f9e6a7b82',
    name: 'ai_request_finished',
    version: 1,
    actorKey: analytics.actorKey(secret, 'test', 5),
    labId: 3,
    attemptId,
    properties: { requestId, outcome: 'COMPLETED', latencyBucket: '5_15s', fallback: true },
  });
  const noQueries = {
    $queryRaw: async () => assert.fail('payload already has attempt and lab'),
  };
  const panel = await analytics.buildAnalyticsRow(
    noQueries,
    {
      eventId: '3e9a6d8b-1d6b-4ebc-8c6f-5e4a0f7b8c93',
      type: 'AI_PANEL_OPENED',
      version: 1,
      payload: { userId: 5, attemptId, labId: 3, entryPoint: 'panel', eligible: true },
    },
    config
  );
  assert.deepEqual(panel.properties, { entryPoint: 'panel', eligible: true });
  assert.equal(
    await analytics.buildAnalyticsRow(
      noQueries,
      { eventId: panel.eventId, type: 'AI_RECEIPT_RECORDED', payload: { requestId } },
      config
    ),
    null
  );
});

test('the metrics script prints counts and warnings without identifiers', () => {
  const { render } = require('../scripts/ai-metrics.cjs');
  const output = render(
    analytics.summarizeMetrics({
      days: 7,
      labId: 2,
      funnel: { attempts: 3n, panel: 3n, accepted: 2n, viewed: 1n, recovered: 0n },
    })
  );
  assert.match(output, /Cửa sổ: 7 ngày, lab 2/);
  assert.match(output, /Mở khung trợ lý\s+3\s+100%/);
  assert.match(output, /SMALL_SAMPLE/);
});
