// BE-08 unit tests: retention periods, ledger file format and the overdue alert.
// No database; the integration test in context.integration.test.js covers the SQL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RETENTION, ledgerFile, parseLedger, retentionOverdue } = require('./retentionPolicy');
const { evaluateAlerts } = require('./observability');

test('retention periods follow the agreed policy and outlive 30-day backups', () => {
  assert.equal(RETENTION.chatDays, 90);
  assert.equal(RETENTION.snapshotDays, 7);
  assert.equal(RETENTION.purgeSlaHours, 24);
  assert.ok(RETENTION.analyticsDays >= 395);
  assert.ok(RETENTION.ledgerDays > 30, 'ledger must outlive every restorable backup');
  assert.ok(Object.isFrozen(RETENTION));
});

test('ledger file round-trips ids and times only', () => {
  const rows = [
    {
      kind: 'CONVERSATION',
      conversationId: '0F8FAD5B-D9CB-469F-A165-70867728950E',
      conversationEpoch: 2,
      userId: null,
      requestedAt: new Date('2026-12-20T10:00:00Z'),
    },
    {
      kind: 'ACCOUNT',
      conversationId: null,
      conversationEpoch: null,
      userId: 42,
      requestedAt: new Date('2026-12-21T10:00:00Z'),
    },
  ];
  const file = ledgerFile(rows, new Date('2026-12-28T00:00:00Z'));
  assert.equal(file.format, 'ccna-ai-deletion-ledger');
  assert.deepEqual(Object.keys(file.entries[1]).sort(), ['kind', 'requestedAt', 'userId']);
  const parsed = parseLedger(JSON.stringify(file));
  assert.deepEqual(parsed, [
    {
      kind: 'CONVERSATION',
      conversationId: '0f8fad5b-d9cb-469f-a165-70867728950e',
      conversationEpoch: 2,
      requestedAt: '2026-12-20T10:00:00.000Z',
    },
    { kind: 'ACCOUNT', userId: 42, requestedAt: '2026-12-21T10:00:00.000Z' },
  ]);
});

test('ledger parser rejects unknown formats, extra fields and bad values', () => {
  const base = { format: 'ccna-ai-deletion-ledger', version: 1 };
  const entry = {
    kind: 'CONVERSATION',
    conversationId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    conversationEpoch: 1,
    requestedAt: '2026-12-20T10:00:00.000Z',
  };
  for (const bad of [
    null,
    { ...base, version: 2, entries: [] },
    { format: 'other', version: 1, entries: [] },
    { ...base, entries: [{ ...entry, content: 'chat text' }] },
    { ...base, entries: [{ ...entry, conversationEpoch: 0 }] },
    { ...base, entries: [{ ...entry, conversationId: 'not-a-uuid' }] },
    { ...base, entries: [{ ...entry, requestedAt: 'yesterday' }] },
    { ...base, entries: [{ kind: 'ACCOUNT', userId: '42', requestedAt: entry.requestedAt }] },
    { ...base, entries: [{ kind: 'ACCOUNT', userId: 42, email: 'a@b.c', requestedAt: entry.requestedAt }] },
    { ...base, entries: [{ ...entry, kind: 'MESSAGE' }] },
  ])
    assert.throws(() => parseLedger(bad), { code: 'AI_INVALID_LEDGER' });
  assert.deepEqual(parseLedger({ ...base, entries: [] }), []);
});

test('overdue deletions raise one SEV2 alert per hour', () => {
  const status = {
    accounts: { due: 1, overdue: 1 },
    chats: { due: 3, overdue: 0 },
    snapshots: { due: 0, overdue: 2 },
    facts: { due: 1, overdue: 1 },
    receipts: { due: 0, overdue: 0 },
  };
  assert.equal(retentionOverdue(status), 4);
  assert.equal(retentionOverdue(null), 0);
  const now = new Date('2026-12-28T07:30:00Z');
  const alerts = evaluateAlerts(
    { budget: { environment: 'pilot' }, retention: { overdue: 3, accountsOverdue: 1 } },
    { now }
  );
  const alert = alerts.find((a) => a.code === 'AI_RETENTION_OVERDUE');
  assert.equal(alert.severity, 'SEV2');
  assert.equal(alert.values.overdue, 3);
  const later = evaluateAlerts(
    { budget: { environment: 'pilot' }, retention: { overdue: 3 } },
    { now: new Date('2026-12-28T07:59:00Z') }
  ).find((a) => a.code === 'AI_RETENTION_OVERDUE');
  assert.equal(later.key, alert.key);
  assert.equal(
    evaluateAlerts({ budget: { environment: 'pilot' }, retention: { overdue: 0 } }).some(
      (a) => a.code === 'AI_RETENTION_OVERDUE'
    ),
    false
  );
});
