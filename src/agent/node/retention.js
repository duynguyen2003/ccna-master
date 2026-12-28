// BE-08: deletion, retention and the deletion ledger.
//
// - purgeConversationContent: ends pending work and removes chat content. Used by
//   "delete conversation" (reset), account deletion, retention expiry and ledger replay.
// - Account deletion: the admin soft delete leaves AI rows attached. The sweeper
//   purges chat, detaches user/attempt/conversation from requests and keeps every
//   provider call, reservation and adjustment, so unresolved accounting is not lost.
// - Retention: chat 90 days after the last question, request snapshots and call facts
//   7 days after the request ended, retained receipts at their 24-hour expiry,
//   exported outbox rows 30 days, analytics rows 13 months, ledger rows 90 days.
// - Ledger: one row per deleted conversation epoch or deleted account, without chat
//   text. Export it before restoring an older backup and apply it afterwards.
const { clock, pending, terminal, releaseSlot } = require('./lifecycle');
const { settle } = require('./settlement');
const { actorKey } = require('./analytics');
const { RETENTION, parseLedger, ledgerFile, retentionOverdue } = require('./retentionPolicy');

const MAX_EPOCH = 2147483647;
const num = (value) => (value === null || value === undefined ? 0 : Number(value));

// Caller holds the conversation row lock (and the attempt lock when there is one).
// `belowEpoch` limits the purge to older epochs (ledger replay); default purges all.
async function purgeConversationContent(
  tx,
  conversationId,
  { now, reason, environment, belowEpoch = MAX_EPOCH }
) {
  const rows = await tx.aiRequest.findMany({
    where: {
      conversationId,
      conversationEpoch: { lt: belowEpoch },
      status: { in: ['QUEUED', 'RUNNING'] },
    },
    orderBy: { id: 'asc' },
  });
  if (rows.length && environment)
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ai-admission:${environment}`}, 1))::text`;
  for (const row of rows) {
    if (!pending(row)) continue;
    const call = await tx.aiProviderCall.findUnique({
      where: { requestId_stepIndex: { requestId: row.id, stepIndex: 0 } },
    });
    const beforeDispatch = !call || call.state === 'PLANNED';
    if (call && beforeDispatch)
      await tx.aiProviderCall.update({
        where: { id: call.id },
        data: { state: 'KNOWN_FAILURE', suppressionReason: reason },
      });
    await terminal(tx, { row, call, now }, 'DELETED');
    await settle(tx, row, beforeDispatch ? 0n : call.costMicros, false, now);
    if (beforeDispatch || ['RECEIVED', 'KNOWN_FAILURE'].includes(call.state))
      await releaseSlot(tx, row.id);
  }
  // Content goes now; request ids, usage and reservations stay for late receipts.
  const messages = await tx.aiMessage.deleteMany({
    where: { conversationId, epoch: { lt: belowEpoch } },
  });
  await tx.$executeRaw`UPDATE ai_provider_calls SET analyze_input = NULL, receipt_payload = NULL,
      suppression_reason = ${reason}
    WHERE request_id IN (SELECT id FROM ai_requests
      WHERE conversation_id = ${conversationId}::uuid AND conversation_epoch < ${belowEpoch}::int)
      AND (analyze_input IS NOT NULL OR receipt_payload IS NOT NULL)`;
  await tx.$executeRaw`UPDATE ai_requests SET snapshot = NULL, purged_at = COALESCE(purged_at, ${now})
    WHERE conversation_id = ${conversationId}::uuid AND conversation_epoch < ${belowEpoch}::int`;
  return { cancelled: rows.length, messages: messages.count };
}

// Same lock order as lifecycle.locked(): attempt -> conversation -> policy.
async function lockConversation(tx, { id, attemptId }, environment) {
  if (attemptId)
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${attemptId}, 0))::text`;
  const [row] = await tx.$queryRaw`SELECT id FROM ai_conversations WHERE id = ${id}::uuid FOR UPDATE`;
  if (!row) return null;
  if (environment)
    await tx.$queryRaw`SELECT environment FROM ai_runtime_policies WHERE environment = ${environment} FOR SHARE`;
  return tx.aiConversation.findUnique({ where: { id } });
}

const transaction = (prisma, fn) => prisma.$transaction(fn, { timeout: 30000, maxWait: 10000 });

// Admin account deletion: soft delete and ledger row in one transaction, so the
// deletion is in every ledger export from that moment, before the sweeper purges.
async function deleteAccount(prisma, userId, now = new Date()) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.update({
      where: { id: userId },
      data: { deletedAt: now, isActive: false, sessionVersion: { increment: 1 } },
    });
    await tx.aiDeletionLedger.upsert({
      where: { userId },
      create: { kind: 'ACCOUNT', userId, requestedAt: now },
      update: { requestedAt: now, purgedAt: null },
    });
    return user;
  });
}

function retentionService(prisma, config = {}, options = {}) {
  const environment = config.environment;
  const ownerSecret = config.ownerSecret ?? process.env.AI_OWNER_SECRET;
  const policy = { ...RETENTION, ...(options.policy || {}) };
  const batch = policy.batchSize;

  async function purgeAccountConversation(conversation) {
    return transaction(prisma, async (tx) => {
      const current = await lockConversation(tx, conversation, environment);
      if (!current) return 0;
      const now = await clock(tx);
      await purgeConversationContent(tx, current.id, { now, reason: 'ACCOUNT_DELETED', environment });
      // Detach identity; provider calls, reservations and adjustments stay untouched.
      await tx.$executeRaw`UPDATE ai_requests SET user_id = NULL, attempt_id = NULL, conversation_id = NULL
        WHERE conversation_id = ${current.id}::uuid`;
      await tx.$executeRaw`DELETE FROM ai_conversations WHERE id = ${current.id}::uuid`;
      return 1;
    });
  }

  // One deleted account. Safe to repeat; returns false while work remains.
  async function purgeAccount(userId, requestedAt) {
    const conversations = await prisma.aiConversation.findMany({
      where: { userId },
      select: { id: true, attemptId: true },
      orderBy: { id: 'asc' },
      take: batch,
    });
    for (const conversation of conversations) await purgeAccountConversation(conversation);
    if (conversations.length === batch) return false;
    return transaction(prisma, async (tx) => {
      const now = await clock(tx);
      await tx.$executeRaw`DELETE FROM ai_feedback WHERE user_id = ${userId}`;
      // Analytics keep their counts but no longer point at the person.
      const key = ownerSecret && environment ? actorKey(ownerSecret, environment, userId) : null;
      if (key)
        await tx.$executeRaw`UPDATE ai_analytics_events SET actor_key = NULL, attempt_id = NULL
          WHERE actor_key = ${key}`;
      await tx.$executeRaw`UPDATE ai_analytics_events SET actor_key = NULL, attempt_id = NULL
        WHERE attempt_id IN (SELECT id FROM lab_attempts WHERE user_id = ${userId}::int)`;
      // Events not yet exported (or kept for 30 days) lose the person's ids too.
      await tx.$executeRaw`UPDATE ai_event_outbox SET payload = payload - 'userId' - 'attemptId'
        WHERE payload->>'userId' = ${String(userId)}
          OR payload->>'attemptId' IN (SELECT id::text FROM lab_attempts WHERE user_id = ${userId}::int)`;
      await tx.aiDeletionLedger.upsert({
        where: { userId },
        create: { kind: 'ACCOUNT', userId, requestedAt, purgedAt: now },
        update: { purgedAt: now },
      });
      return true;
    });
  }

  // Deleted accounts that still have AI data, or a ledger entry waiting for replay.
  async function purgeDeletedAccounts() {
    const users = await prisma.$queryRaw`SELECT u.id FROM users u
      WHERE u.deleted_at IS NOT NULL AND (
        EXISTS (SELECT 1 FROM ai_conversations c WHERE c.user_id = u.id) OR
        EXISTS (SELECT 1 FROM ai_feedback f WHERE f.user_id = u.id) OR
        -- Panel or funnel events with no conversation (BE-07) still name the person.
        EXISTS (SELECT 1 FROM ai_event_outbox o WHERE o.payload->>'userId' = u.id::text) OR
        EXISTS (SELECT 1 FROM ai_analytics_events e JOIN lab_attempts a ON a.id = e.attempt_id
          WHERE a.user_id = u.id) OR
        EXISTS (SELECT 1 FROM ai_deletion_ledger l WHERE l.user_id = u.id AND l.purged_at IS NULL))
      ORDER BY u.id LIMIT ${batch}::int`;
    let done = 0;
    for (const { id } of users) {
      const user = await prisma.user.findUnique({
        where: { id: num(id) },
        select: { id: true, deletedAt: true },
      });
      if (!user?.deletedAt) continue;
      const entry = await prisma.aiDeletionLedger.findUnique({ where: { userId: user.id } });
      if (await purgeAccount(user.id, entry?.requestedAt ?? user.deletedAt)) done++;
    }
    return done;
  }

  // Chat untouched for `chatDays` since the last question. No epoch change: an
  // open tab keeps working; the conversation simply starts empty.
  async function expireChats() {
    const rows = await prisma.$queryRaw`SELECT c.id::text AS id, c.attempt_id::text AS "attemptId"
      FROM ai_conversations c
      WHERE EXISTS (SELECT 1 FROM ai_messages m WHERE m.conversation_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM ai_requests p WHERE p.conversation_id = c.id
          AND p.status IN ('QUEUED', 'RUNNING'))
        AND GREATEST(c.updated_at, COALESCE((SELECT max(r.created_at) FROM ai_requests r
          WHERE r.conversation_id = c.id), c.created_at))
          < clock_timestamp() - make_interval(days => ${policy.chatDays}::int)
      ORDER BY c.id LIMIT ${batch}::int`;
    let count = 0;
    for (const row of rows)
      count += await transaction(prisma, async (tx) => {
        const current = await lockConversation(tx, row, environment);
        if (!current) return 0;
        const now = await clock(tx);
        // Re-check under the lock: a question may have arrived meanwhile.
        const [{ fresh }] = await tx.$queryRaw`SELECT EXISTS (SELECT 1 FROM ai_requests r
            WHERE r.conversation_id = ${current.id}::uuid AND (r.status IN ('QUEUED', 'RUNNING')
              OR r.created_at >= clock_timestamp() - make_interval(days => ${policy.chatDays}::int))) AS fresh`;
        if (fresh) return 0;
        await purgeConversationContent(tx, current.id, {
          now,
          reason: 'RETENTION_EXPIRED',
          environment,
        });
        return 1;
      });
    return count;
  }

  async function expireDetails() {
    // Full request snapshot and the facts sent to the model: 7 days after the end.
    const snapshots = await prisma.$executeRaw`UPDATE ai_requests SET snapshot = NULL
      WHERE id IN (SELECT id FROM ai_requests WHERE snapshot IS NOT NULL
        AND status NOT IN ('QUEUED', 'RUNNING')
        AND finished_at < clock_timestamp() - make_interval(days => ${policy.snapshotDays}::int)
        ORDER BY finished_at LIMIT ${batch * 10}::int)`;
    const facts = await prisma.$executeRaw`UPDATE ai_provider_calls c SET analyze_input = NULL
      WHERE c.id IN (SELECT c2.id FROM ai_provider_calls c2 JOIN ai_requests r ON r.id = c2.request_id
        WHERE c2.analyze_input IS NOT NULL AND r.status NOT IN ('QUEUED', 'RUNNING')
          AND r.finished_at < clock_timestamp() - make_interval(days => ${policy.snapshotDays}::int)
        LIMIT ${batch * 10}::int)`;
    // Raw receipts kept for review expire 24 hours after they arrived.
    const receipts = await prisma.$executeRaw`UPDATE ai_provider_calls c SET receipt_payload = NULL
      WHERE c.id IN (SELECT c2.id FROM ai_provider_calls c2 JOIN ai_requests r ON r.id = c2.request_id
        WHERE c2.receipt_payload IS NOT NULL AND c2.receipt_expires_at < clock_timestamp()
          AND r.status NOT IN ('QUEUED', 'RUNNING')
        LIMIT ${batch * 10}::int)`;
    const outbox = await prisma.$executeRaw`DELETE FROM ai_event_outbox
      WHERE event_id IN (SELECT event_id FROM ai_event_outbox WHERE exported_at IS NOT NULL
        AND exported_at < clock_timestamp() - make_interval(days => ${policy.outboxDays}::int)
        LIMIT ${batch * 10}::int)`;
    const analytics = await prisma.$executeRaw`DELETE FROM ai_analytics_events
      WHERE event_id IN (SELECT event_id FROM ai_analytics_events
        WHERE occurred_at < clock_timestamp() - make_interval(days => ${policy.analyticsDays}::int)
        LIMIT ${batch * 10}::int)`;
    const ledger = await prisma.$executeRaw`DELETE FROM ai_deletion_ledger
      WHERE purged_at IS NOT NULL
        AND purged_at < clock_timestamp() - make_interval(days => ${policy.ledgerDays}::int)`;
    return { snapshots, facts, receipts, outbox, analytics, ledger };
  }

  // One retention pass. Each step is independent so one failure does not block the rest.
  async function run({ onError = () => {} } = {}) {
    const result = { accounts: 0, chats: 0 };
    for (const [name, step] of [
      ['accounts', purgeDeletedAccounts],
      ['chats', expireChats],
      ['details', expireDetails],
    ]) {
      try {
        const value = await step();
        if (typeof value === 'number') result[name] = value;
        else Object.assign(result, value);
      } catch (error) {
        onError(error, name);
      }
    }
    return result;
  }

  async function exportLedger() {
    const rows = await prisma.aiDeletionLedger.findMany({
      orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
    });
    return ledgerFile(rows, new Date());
  }

  // After restoring an older backup: deletions made after that backup run again.
  async function applyLedger(input) {
    const entries = parseLedger(input);
    const result = { conversations: 0, accounts: 0, skipped: 0 };
    for (const entry of entries) {
      if (entry.kind === 'CONVERSATION') {
        await prisma.$executeRaw`INSERT INTO ai_deletion_ledger
            (id, kind, conversation_id, conversation_epoch, requested_at)
          VALUES (gen_random_uuid(), 'CONVERSATION', ${entry.conversationId}::uuid,
            ${entry.conversationEpoch}, ${entry.requestedAt}::timestamptz)
          ON CONFLICT (conversation_id, conversation_epoch) DO NOTHING`;
        const hint = await prisma.aiConversation.findUnique({
          where: { id: entry.conversationId },
          select: { id: true, attemptId: true },
        });
        await transaction(prisma, async (tx) => {
          const now = await clock(tx);
          const current = hint ? await lockConversation(tx, hint, environment) : null;
          if (current) {
            await purgeConversationContent(tx, current.id, {
              now,
              reason: 'DELETION_REPLAYED',
              environment,
              belowEpoch: entry.conversationEpoch,
            });
            if (current.epoch < entry.conversationEpoch)
              await tx.aiConversation.update({
                where: { id: current.id },
                data: { epoch: entry.conversationEpoch },
              });
          }
          await tx.$executeRaw`UPDATE ai_deletion_ledger SET purged_at = ${now}
            WHERE conversation_id = ${entry.conversationId}::uuid
              AND conversation_epoch = ${entry.conversationEpoch}`;
        });
        if (hint) result.conversations++;
        else result.skipped++;
      } else {
        await prisma.$executeRaw`INSERT INTO ai_deletion_ledger (id, kind, user_id, requested_at)
          VALUES (gen_random_uuid(), 'ACCOUNT', ${entry.userId}, ${entry.requestedAt}::timestamptz)
          ON CONFLICT (user_id) DO UPDATE SET purged_at = NULL`;
        const user = await prisma.user.findUnique({ where: { id: entry.userId } });
        if (!user) {
          await prisma.aiDeletionLedger.update({
            where: { userId: entry.userId },
            data: { purgedAt: new Date() },
          });
          result.skipped++;
          continue;
        }
        if (!user.deletedAt)
          await prisma.user.update({
            where: { id: user.id },
            data: {
              deletedAt: new Date(entry.requestedAt),
              isActive: false,
              sessionVersion: { increment: 1 },
            },
          });
        while (!(await purgeAccount(user.id, new Date(entry.requestedAt)))) {
          /* next batch */
        }
        result.accounts++;
      }
    }
    return result;
  }

  return {
    policy,
    run,
    purgeAccount,
    purgeDeletedAccounts,
    expireChats,
    expireDetails,
    exportLedger,
    applyLedger,
    status: () => retentionStatus(prisma, { policy }),
  };
}

// Purge timeliness. "Due" items are past their retention time; "overdue" items are
// past it by more than the purge window (24 hours). Lag comes from the ledger.
async function retentionStatus(db, { policy: input = {} } = {}) {
  const policy = { ...RETENTION, ...input };
  const sla = policy.purgeSlaHours;
  const [accounts] = await db.$queryRaw`SELECT count(*) AS due,
      count(*) FILTER (WHERE (u.deleted_at AT TIME ZONE 'UTC')
        < clock_timestamp() - make_interval(hours => ${sla}::int)) AS overdue
    FROM users u
    WHERE u.deleted_at IS NOT NULL AND (
      EXISTS (SELECT 1 FROM ai_conversations c WHERE c.user_id = u.id) OR
      EXISTS (SELECT 1 FROM ai_feedback f WHERE f.user_id = u.id) OR
      EXISTS (SELECT 1 FROM ai_event_outbox o WHERE o.payload->>'userId' = u.id::text) OR
      EXISTS (SELECT 1 FROM ai_analytics_events e JOIN lab_attempts a ON a.id = e.attempt_id
        WHERE a.user_id = u.id) OR
      EXISTS (SELECT 1 FROM ai_deletion_ledger l WHERE l.user_id = u.id AND l.purged_at IS NULL))`;
  const [chats] = await db.$queryRaw`WITH last AS (
      SELECT GREATEST(c.updated_at, COALESCE((SELECT max(r.created_at) FROM ai_requests r
        WHERE r.conversation_id = c.id), c.created_at)) AS at
      FROM ai_conversations c
      WHERE EXISTS (SELECT 1 FROM ai_messages m WHERE m.conversation_id = c.id))
    SELECT count(*) FILTER (WHERE at < clock_timestamp() - make_interval(days => ${policy.chatDays}::int)) AS due,
      count(*) FILTER (WHERE at < clock_timestamp() - make_interval(days => ${policy.chatDays}::int)
        - make_interval(hours => ${sla}::int)) AS overdue
    FROM last`;
  const [details] = await db.$queryRaw`SELECT
      (SELECT count(*) FROM ai_requests WHERE snapshot IS NOT NULL
        AND status NOT IN ('QUEUED', 'RUNNING')
        AND finished_at < clock_timestamp() - make_interval(days => ${policy.snapshotDays}::int)) AS snapshots_due,
      (SELECT count(*) FROM ai_requests WHERE snapshot IS NOT NULL
        AND status NOT IN ('QUEUED', 'RUNNING')
        AND finished_at < clock_timestamp() - make_interval(days => ${policy.snapshotDays}::int)
          - make_interval(hours => ${sla}::int)) AS snapshots_overdue,
      (SELECT count(*) FROM ai_provider_calls c JOIN ai_requests r ON r.id = c.request_id
        WHERE c.analyze_input IS NOT NULL AND r.status NOT IN ('QUEUED', 'RUNNING')
        AND r.finished_at < clock_timestamp() - make_interval(days => ${policy.snapshotDays}::int)) AS facts_due,
      (SELECT count(*) FROM ai_provider_calls c JOIN ai_requests r ON r.id = c.request_id
        WHERE c.analyze_input IS NOT NULL AND r.status NOT IN ('QUEUED', 'RUNNING')
        AND r.finished_at < clock_timestamp() - make_interval(days => ${policy.snapshotDays}::int)
          - make_interval(hours => ${sla}::int)) AS facts_overdue,
      (SELECT count(*) FROM ai_provider_calls WHERE receipt_payload IS NOT NULL
        AND receipt_expires_at < clock_timestamp()) AS receipts_due,
      (SELECT count(*) FROM ai_provider_calls WHERE receipt_payload IS NOT NULL
        AND receipt_expires_at < clock_timestamp() - make_interval(hours => ${sla}::int)) AS receipts_overdue,
      (SELECT count(*) FROM ai_deletion_ledger WHERE purged_at IS NULL) AS ledger_pending`;
  const lag = await db.$queryRaw`SELECT kind, count(*) AS n,
      COALESCE(percentile_cont(0.95) WITHIN GROUP (
        ORDER BY extract(epoch FROM (purged_at - requested_at))), 0)::float8 AS p95,
      COALESCE(max(extract(epoch FROM (purged_at - requested_at))), 0)::float8 AS max
    FROM ai_deletion_ledger
    WHERE purged_at IS NOT NULL AND purged_at >= clock_timestamp() - interval '30 days'
    GROUP BY kind ORDER BY kind`;
  const out = {
    policy,
    accounts: { due: num(accounts?.due), overdue: num(accounts?.overdue) },
    chats: { due: num(chats?.due), overdue: num(chats?.overdue) },
    snapshots: { due: num(details?.snapshots_due), overdue: num(details?.snapshots_overdue) },
    facts: { due: num(details?.facts_due), overdue: num(details?.facts_overdue) },
    receipts: { due: num(details?.receipts_due), overdue: num(details?.receipts_overdue) },
    ledgerPending: num(details?.ledger_pending),
    lag30d: Object.fromEntries(
      lag.map((row) => [
        row.kind,
        {
          count: num(row.n),
          p95Seconds: Math.max(0, Math.round(num(row.p95))),
          maxSeconds: Math.max(0, Math.round(num(row.max))),
        },
      ])
    ),
  };
  out.overdue = retentionOverdue(out);
  return out;
}

module.exports = {
  RETENTION,
  deleteAccount,
  purgeConversationContent,
  retentionService,
  retentionStatus,
};
