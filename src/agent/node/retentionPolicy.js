// BE-08 retention periods and the deletion-ledger file format. No database access,
// so the CLI and unit tests can load it without a Prisma client.
//
// Periods follow docs/ai-lab-assistant/04-quality-operations-and-release.md §7.2.
// Backups are kept 30 days, so ledger rows (90 days) outlive every restorable backup.
const RETENTION = Object.freeze({
  chatDays: 90, // chat, evidence shown and feedback: 90 days after the last question
  snapshotDays: 7, // full request snapshot and facts sent to the model
  outboxDays: 30, // exported outbox rows (ids and codes only)
  analyticsDays: 395, // pseudonymous analytics rows: 13 months
  ledgerDays: 90, // deletion ledger rows after they were applied
  purgeSlaHours: 24, // a deleted or expired item must be gone within this window
  batchSize: 100,
});

const FORMAT = 'ccna-ai-deletion-ledger';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = (detail) =>
  Object.assign(new Error(`Invalid deletion ledger: ${detail}`), { code: 'AI_INVALID_LEDGER' });

// The file holds ids and times only: no chat text, email or name.
function ledgerFile(rows, exportedAt = new Date()) {
  return {
    format: FORMAT,
    version: 1,
    exportedAt: exportedAt.toISOString(),
    entries: rows.map((row) =>
      row.kind === 'CONVERSATION'
        ? {
            kind: 'CONVERSATION',
            conversationId: row.conversationId,
            conversationEpoch: row.conversationEpoch,
            requestedAt: new Date(row.requestedAt).toISOString(),
          }
        : {
            kind: 'ACCOUNT',
            userId: row.userId,
            requestedAt: new Date(row.requestedAt).toISOString(),
          }
    ),
  };
}

function parseLedger(input) {
  const data = typeof input === 'string' ? JSON.parse(input) : input;
  if (!data || data.format !== FORMAT || data.version !== 1 || !Array.isArray(data.entries))
    throw invalid('unknown format');
  if (data.entries.length > 1000000) throw invalid('too many entries');
  return data.entries.map((entry, index) => {
    const at = `entry ${index}`;
    if (!entry || typeof entry !== 'object') throw invalid(at);
    const requestedAt = new Date(entry.requestedAt);
    if (typeof entry.requestedAt !== 'string' || !Number.isFinite(+requestedAt))
      throw invalid(`${at} requestedAt`);
    if (entry.kind === 'CONVERSATION') {
      if (
        Object.keys(entry).sort().join() !== 'conversationEpoch,conversationId,kind,requestedAt' ||
        typeof entry.conversationId !== 'string' ||
        !UUID.test(entry.conversationId) ||
        !Number.isSafeInteger(entry.conversationEpoch) ||
        entry.conversationEpoch < 1 ||
        entry.conversationEpoch > 2147483647
      )
        throw invalid(at);
      return {
        kind: 'CONVERSATION',
        conversationId: entry.conversationId.toLowerCase(),
        conversationEpoch: entry.conversationEpoch,
        requestedAt: requestedAt.toISOString(),
      };
    }
    if (entry.kind === 'ACCOUNT') {
      if (
        Object.keys(entry).sort().join() !== 'kind,requestedAt,userId' ||
        !Number.isSafeInteger(entry.userId) ||
        entry.userId < 1 ||
        entry.userId > 2147483647
      )
        throw invalid(at);
      return { kind: 'ACCOUNT', userId: entry.userId, requestedAt: requestedAt.toISOString() };
    }
    throw invalid(`${at} kind`);
  });
}

// Pure alert rule input: anything past its retention time plus the purge window.
function retentionOverdue(status) {
  if (!status) return 0;
  return ['accounts', 'chats', 'snapshots', 'facts', 'receipts'].reduce(
    (sum, key) => sum + (Number(status[key]?.overdue) || 0),
    0
  );
}

module.exports = { RETENTION, FORMAT, ledgerFile, parseLedger, retentionOverdue };
