// BE-07: learner feedback events, pseudonymous analytics export and first metrics.
//
// Business events are written to ai_event_outbox inside the transaction that
// changes state, so a rolled-back write leaves no "success" event behind. The
// exporter copies them into ai_analytics_events with ON CONFLICT DO NOTHING: a
// retry after a crash or timeout can never count an event twice. Exported rows
// carry an HMAC actor key, internal ids and allowlisted codes only. Prompts, CLI
// output, answers and feedback comments never leave the outbox payload builder.
const { createHmac } = require('node:crypto');
const { VERSION } = require('@ccna/shared/aiLabContract');
const { withAiAccess } = require('./access');
const { fail } = require('./quota');
const { clock } = require('./lifecycle');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL = [
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'REVOKED',
  'DELETED',
  'OUTCOME_UNKNOWN',
];
const INTENTS = ['NEXT_STEP', 'DIAGNOSE', 'EXPLAIN_CONCEPT', 'LAB_REVIEW'];
// Mirrors FeedbackRequest.reasonCode in the v1 contract (checked by analytics.test.js).
const REASONS = [
  'WRONG_FACT',
  'WRONG_DEVICE',
  'UNSUPPORTED_COMMAND',
  'TOO_MUCH_SOLUTION',
  'TOO_VAGUE',
  'STALE',
  'SLOW',
  'OTHER',
];
const CHECK_STATES = ['failed', 'passed', 'blocked'];
const LATENCY_BUCKETS = ['lt_5s', '5_15s', '15_30s', '30_60s', 'gt_60s'];
const PANEL_WINDOW_MS = 10 * 60 * 1000;
const RECOVERY_WINDOW_MINUTES = 15;
const SMALL_SAMPLE_ATTEMPTS = 20;
const SMALL_FEEDBACK_SAMPLE = 30;
const MAX_TRANSITIONS = 50;

const keyed = (secret, label, value) =>
  createHmac('sha256', secret).update(`ccna-ai-analytics:v1:${label}:${value}`).digest('hex');
const usable = (secret) => typeof secret === 'string' && secret.length >= 32;

// Stable per environment, not reversible without the server secret.
function actorKey(secret, environment, userId) {
  if (!Number.isSafeInteger(userId)) return null;
  return keyed(secret, `actor:${environment}`, userId).slice(0, 32);
}

// A deterministic event id turns "one event per actor and message" into a
// primary-key conflict instead of a check-then-insert race.
function derivedEventId(secret, label, parts) {
  const h = keyed(secret, `event:${label}`, parts.join(':'));
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const id = (v) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : undefined);
const int = (v) => (Number.isSafeInteger(v) ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const oneOf = (list) => (v) => (list.includes(v) ? v : undefined);
const nullable = (check) => (v) => (v === null ? null : check(v));
const slug = (v) => (typeof v === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(v) ? v : undefined);
const hex32 = (v) => (typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) ? v : undefined);
const taskId = (v) =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(v) ? v : undefined;

// Allowlist per exported event. Anything not named here is dropped, so a new
// payload field (or a careless one) cannot leak text into analytics.
const PROPERTIES = {
  ai_panel_opened: { entryPoint: slug, eligible: bool },
  ai_request_accepted: {
    requestId: id,
    intent: oneOf(INTENTS),
    hintLevel: int,
    contextRevision: nullable(int),
  },
  ai_request_finished: {
    requestId: id,
    outcome: oneOf(TERMINAL),
    latencyBucket: oneOf(LATENCY_BUCKETS),
    fallback: bool,
  },
  ai_answer_viewed: { messageId: id, requestId: id },
  ai_feedback_recorded: {
    messageId: id,
    requestId: id,
    helpful: bool,
    reasonCode: nullable(oneOf(REASONS)),
  },
  lab_check_transition: {
    taskId,
    from: oneOf(CHECK_STATES),
    to: oneOf(CHECK_STATES),
    revision: int,
  },
  ai_conversation_deleted: { conversationKey: hex32 },
};

function sanitizeProperties(name, input) {
  const spec = PROPERTIES[name];
  if (!spec) return null;
  const output = {};
  for (const [field, check] of Object.entries(spec)) {
    if (input?.[field] === undefined) continue;
    const value = check(input[field]);
    if (value !== undefined) output[field] = value;
  }
  return output;
}

const OUTBOX_NAMES = {
  AI_PANEL_OPENED: 'ai_panel_opened',
  AI_REQUEST_QUEUED: 'ai_request_accepted',
  AI_ANSWER_VIEWED: 'ai_answer_viewed',
  AI_FEEDBACK_RECORDED: 'ai_feedback_recorded',
  LAB_CHECK_TRANSITION: 'lab_check_transition',
  AI_CONVERSATION_RESET: 'ai_conversation_deleted',
};
// Operational outbox types (dispatch, receipts, requeue...) are not analytics.
function analyticsName(type) {
  if (OUTBOX_NAMES[type]) return OUTBOX_NAMES[type];
  if (type.startsWith('AI_REQUEST_') && TERMINAL.includes(type.slice(11)))
    return 'ai_request_finished';
  return null;
}

function latencyBucket(ms) {
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  if (ms < 5000) return 'lt_5s';
  if (ms < 15000) return '5_15s';
  if (ms < 30000) return '15_30s';
  if (ms < 60000) return '30_60s';
  return 'gt_60s';
}

const checkState = (check) =>
  check.status === 'blocked' ? 'blocked' : check.passed === true ? 'passed' : 'failed';

// Compares two buildLabProgress() results; only tasks present in both count.
function checkTransitions(before, after) {
  const previous = new Map((before?.checks || []).map((check) => [check.id, checkState(check)]));
  const changes = [];
  for (const check of after?.checks || []) {
    const from = previous.get(check.id);
    const to = checkState(check);
    if (from && from !== to && taskId(check.id)) changes.push({ taskId: check.id, from, to });
  }
  return changes.slice(0, MAX_TRANSITIONS);
}

// Called by the lab command transaction. Only attempts that have an AI
// conversation are measured, so labs without the assistant pay nothing extra.
async function recordCheckTransitions(tx, { userId, attempt, revision, before, after }) {
  const changes = checkTransitions(before, after);
  for (const change of changes)
    await tx.aiEventOutbox.create({
      data: {
        type: 'LAB_CHECK_TRANSITION',
        payload: { userId, attemptId: attempt.id, labId: attempt.labId, revision, ...change },
      },
    });
  return changes.length;
}

// Point read on the (user_id, attempt_id) unique index. Callers run it before
// taking the attempt lock so ordinary lab commands do not hold the lock longer.
async function hasAiConversation(db, { userId, attemptId }) {
  if (!Number.isSafeInteger(userId) || !id(attemptId)) return false;
  const conversation = await db.aiConversation.findUnique({
    where: { userId_attemptId: { userId, attemptId } },
    select: { id: true },
  });
  return Boolean(conversation);
}

function feedbackEvent(tx, { userId, attempt, message, previous, row }) {
  // Resubmitting the same rating changes nothing, so it records nothing.
  if (previous && previous.helpful === row.helpful && previous.reasonCode === row.reasonCode)
    return null;
  return tx.aiEventOutbox.create({
    data: {
      type: 'AI_FEEDBACK_RECORDED',
      payload: {
        userId,
        attemptId: attempt.id,
        labId: attempt.labId,
        messageId: message.id,
        requestId: message.requestId,
        helpful: row.helpful,
        reasonCode: row.reasonCode,
      },
    },
  });
}

function parseTrack(input) {
  const keys = Object.keys(input || {});
  const allowed = ['contractVersion', 'type', 'entryPoint', 'messageId'];
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    keys.some((key) => !allowed.includes(key)) ||
    input.contractVersion !== VERSION
  )
    throw fail('AI_INVALID_REQUEST');
  if (input.type === 'ai_panel_opened' && input.messageId === undefined) {
    if (input.entryPoint !== undefined && !slug(input.entryPoint)) throw fail('AI_INVALID_REQUEST');
    return { type: input.type, entryPoint: input.entryPoint || 'panel' };
  }
  if (input.type === 'ai_answer_viewed' && input.entryPoint === undefined && id(input.messageId))
    return { type: input.type, messageId: id(input.messageId) };
  throw fail('AI_INVALID_REQUEST');
}

// Browser funnel events. Eligibility and ownership are checked server side.
function analyticsService(prisma, config) {
  const { environment, ownerSecret } = config;
  return {
    async track(principal, attemptId, input) {
      if (!usable(ownerSecret)) throw fail('AI_DISABLED');
      const body = parseTrack(input);
      return withAiAccess(
        prisma,
        { principal, attemptId, environment },
        async (tx, { attempt }) => {
          let eventId;
          let type;
          let payload;
          if (body.type === 'ai_panel_opened') {
            const bucket = Math.floor(+(await clock(tx)) / PANEL_WINDOW_MS);
            eventId = derivedEventId(ownerSecret, 'panel', [
              environment,
              principal.id,
              attemptId,
              bucket,
            ]);
            type = 'AI_PANEL_OPENED';
            payload = {
              userId: principal.id,
              attemptId,
              labId: attempt.labId,
              entryPoint: body.entryPoint,
              eligible: true,
            };
          } else {
            const conversation = await tx.aiConversation.findFirst({
              where: { userId: principal.id, attemptId, deletedAt: null },
              select: { id: true, epoch: true },
            });
            const message =
              conversation &&
              (await tx.aiMessage.findFirst({
                where: {
                  id: body.messageId,
                  role: 'ASSISTANT',
                  conversationId: conversation.id,
                  epoch: conversation.epoch,
                  request: { userId: principal.id, attemptId },
                },
                select: { id: true, requestId: true },
              }));
            if (!message) throw fail('AI_RESOURCE_NOT_FOUND');
            eventId = derivedEventId(ownerSecret, 'viewed', [
              environment,
              principal.id,
              message.id,
            ]);
            type = 'AI_ANSWER_VIEWED';
            payload = {
              userId: principal.id,
              attemptId,
              labId: attempt.labId,
              messageId: message.id,
              requestId: message.requestId,
            };
          }
          const inserted =
            await tx.$executeRaw`INSERT INTO ai_event_outbox (event_id, type, payload)
          VALUES (${eventId}::uuid, ${type}, ${JSON.stringify(payload)}::jsonb)
          ON CONFLICT (event_id) DO NOTHING`;
          return { contractVersion: VERSION, data: { recorded: Number(inserted) === 1 } };
        }
      );
    },
  };
}

const toNumber = (value) => (value == null ? null : Number(value));

async function buildAnalyticsRow(tx, event, { environment, ownerSecret }) {
  const name = analyticsName(event.type);
  if (!name) return null;
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
  let userId = Number.isSafeInteger(payload.userId) ? payload.userId : null;
  let attemptId = id(payload.attemptId) ?? null;
  let labId = Number.isSafeInteger(payload.labId) ? payload.labId : null;
  const properties = { ...payload };
  if (name === 'ai_request_accepted' || name === 'ai_request_finished') {
    if (name === 'ai_request_finished') properties.outcome = event.type.slice(11);
    const [request] = id(payload.requestId)
      ? await tx.$queryRaw`SELECT r.user_id AS "userId", r.attempt_id::text AS "attemptId",
            a.lab_id AS "labId", r.intent::text AS intent, r.effective_hint_level AS "hintLevel",
            r.source_revision AS "contextRevision", r.response_mode::text AS "responseMode",
            (EXTRACT(EPOCH FROM (r.finished_at - r.created_at)) * 1000)::bigint AS "latencyMs"
          FROM ai_requests r LEFT JOIN lab_attempts a ON a.id = r.attempt_id
          WHERE r.id = ${payload.requestId}::uuid`
      : [];
    if (request) {
      userId ??= toNumber(request.userId);
      attemptId ??= request.attemptId;
      labId ??= toNumber(request.labId);
      if (name === 'ai_request_accepted')
        Object.assign(properties, {
          intent: request.intent,
          hintLevel: toNumber(request.hintLevel),
          contextRevision: toNumber(request.contextRevision),
        });
      else
        Object.assign(properties, {
          fallback: request.responseMode === 'DETERMINISTIC',
          latencyBucket: latencyBucket(toNumber(request.latencyMs)),
        });
    }
  }
  if (name === 'ai_conversation_deleted' && id(payload.conversationId)) {
    const [conversation] = await tx.$queryRaw`SELECT user_id AS "userId",
        attempt_id::text AS "attemptId" FROM ai_conversations
      WHERE id = ${payload.conversationId}::uuid`;
    userId ??= toNumber(conversation?.userId);
    attemptId ??= conversation?.attemptId ?? null;
    properties.conversationKey = keyed(
      ownerSecret,
      'conversation',
      payload.conversationId.toLowerCase()
    ).slice(0, 32);
  }
  if (attemptId && labId == null) {
    const [attempt] = await tx.$queryRaw`SELECT lab_id AS "labId" FROM lab_attempts
      WHERE id = ${attemptId}::uuid`;
    labId = toNumber(attempt?.labId);
  }
  return {
    eventId: event.eventId,
    name,
    version: event.version || 1,
    actorKey: actorKey(ownerSecret, environment, userId),
    labId: Number.isSafeInteger(labId) ? labId : null,
    attemptId: attemptId || null,
    properties: sanitizeProperties(name, properties),
  };
}

const insertAnalyticsRow = (tx, row) => tx.$executeRaw`INSERT INTO ai_analytics_events
    (event_id, name, version, occurred_at, actor_key, lab_id, attempt_id, properties)
  SELECT ${row.eventId}::uuid, ${row.name}, ${row.version}, o.occurred_at, ${row.actorKey},
    ${row.labId}::int, ${row.attemptId}::uuid, ${JSON.stringify(row.properties)}::jsonb
  FROM ai_event_outbox o WHERE o.event_id = ${row.eventId}::uuid
  ON CONFLICT (event_id) DO NOTHING`;

// Each event is its own short transaction: lock, copy, mark exported. A failure
// rolls the copy back and pushes the event out with exponential backoff (max 1 h).
function analyticsExporter(prisma, config, { batchSize = 100, sink = insertAnalyticsRow } = {}) {
  const { environment, ownerSecret } = config;
  async function exportOne(eventId) {
    return prisma.$transaction(async (tx) => {
      const [event] = await tx.$queryRaw`SELECT event_id::text AS "eventId", type, version, payload
        FROM ai_event_outbox
        WHERE event_id = ${eventId}::uuid AND exported_at IS NULL
        FOR UPDATE SKIP LOCKED`;
      if (!event) return 'skipped';
      const row = await buildAnalyticsRow(tx, event, { environment, ownerSecret });
      if (row) await sink(tx, row);
      await tx.$executeRaw`UPDATE ai_event_outbox SET exported_at = clock_timestamp()
        WHERE event_id = ${eventId}::uuid`;
      return row ? 'exported' : 'ignored';
    });
  }
  return {
    async run() {
      const result = { exported: 0, ignored: 0, failed: 0, disabled: !usable(ownerSecret) };
      if (result.disabled) return result;
      const pending = await prisma.$queryRaw`SELECT event_id::text AS id FROM ai_event_outbox
        WHERE exported_at IS NULL AND next_attempt_at <= clock_timestamp()
        ORDER BY next_attempt_at, event_id LIMIT ${batchSize}`;
      for (const { id: eventId } of pending) {
        try {
          const outcome = await exportOne(eventId);
          if (outcome !== 'skipped') result[outcome]++;
        } catch {
          result.failed++;
          await prisma.$executeRaw`UPDATE ai_event_outbox SET retry_count = retry_count + 1,
              next_attempt_at = clock_timestamp()
                + make_interval(secs => LEAST(3600, 5 * power(2, LEAST(retry_count, 12))))
            WHERE event_id = ${eventId}::uuid AND exported_at IS NULL`;
        }
      }
      return result;
    },
  };
}

// Funnel is strict and per attempt: each step counts attempts that also reached
// every earlier step inside the window. Recovery is a task moving to "passed"
// within 15 wall-clock minutes after a viewed answer (no activity heartbeat yet).
async function analyticsMetrics(db, { days = 30, labId = null } = {}) {
  if (!Number.isSafeInteger(days) || days < 1 || days > 366) throw fail('AI_INVALID_REQUEST');
  if (labId !== null && (!Number.isSafeInteger(labId) || labId < 1))
    throw fail('AI_INVALID_REQUEST');
  const [funnel] = await db.$queryRaw`WITH e AS (
      SELECT * FROM ai_analytics_events
      WHERE occurred_at >= clock_timestamp() - make_interval(days => ${days}::int)
        AND (${labId}::int IS NULL OR lab_id = ${labId}::int)
    ), per AS (
      SELECT attempt_id,
        bool_or(name = 'ai_panel_opened') AS panel,
        bool_or(name = 'ai_request_accepted') AS accepted,
        bool_or(name = 'ai_answer_viewed') AS viewed
      FROM e WHERE attempt_id IS NOT NULL GROUP BY attempt_id
    ), recovered AS (
      SELECT DISTINCT t.attempt_id FROM e t
      JOIN e v ON v.attempt_id = t.attempt_id AND v.name = 'ai_answer_viewed'
        AND t.occurred_at > v.occurred_at
        AND t.occurred_at <= v.occurred_at + make_interval(mins => ${RECOVERY_WINDOW_MINUTES}::int)
      WHERE t.name = 'lab_check_transition' AND t.properties->>'to' = 'passed'
        AND t.properties->>'from' <> 'passed'
    )
    SELECT
      (SELECT count(DISTINCT actor_key) FROM e) AS actors,
      (SELECT count(*) FROM e) AS events,
      (SELECT count(*) FROM e WHERE actor_key IS NULL) AS unattributed,
      (SELECT count(*) FROM per WHERE panel OR accepted OR viewed) AS attempts,
      count(*) FILTER (WHERE panel) AS panel,
      count(*) FILTER (WHERE panel AND accepted) AS accepted,
      count(*) FILTER (WHERE panel AND accepted AND viewed) AS viewed,
      count(*) FILTER (WHERE panel AND accepted AND viewed
        AND attempt_id IN (SELECT attempt_id FROM recovered)) AS recovered,
      count(*) FILTER (WHERE accepted AND NOT panel) AS accepted_without_panel,
      count(*) FILTER (WHERE viewed AND NOT accepted) AS viewed_without_accepted
    FROM per`;
  const feedbackRows = await db.$queryRaw`WITH e AS (
      SELECT * FROM ai_analytics_events
      WHERE occurred_at >= clock_timestamp() - make_interval(days => ${days}::int)
        AND (${labId}::int IS NULL OR lab_id = ${labId}::int)
    ), latest AS (
      SELECT DISTINCT ON (actor_key, properties->>'messageId') properties
      FROM e WHERE name = 'ai_feedback_recorded'
      ORDER BY actor_key, properties->>'messageId', occurred_at DESC, event_id DESC
    )
    SELECT (properties->>'helpful')::boolean AS helpful,
      COALESCE(properties->>'reasonCode', 'NONE') AS reason, count(*) AS n
    FROM latest GROUP BY 1, 2`;
  const [viewedAnswers] = await db.$queryRaw`SELECT count(DISTINCT properties->>'messageId') AS n
    FROM ai_analytics_events
    WHERE name = 'ai_answer_viewed'
      AND occurred_at >= clock_timestamp() - make_interval(days => ${days}::int)
      AND (${labId}::int IS NULL OR lab_id = ${labId}::int)`;
  const outcomeRows = await db.$queryRaw`SELECT properties->>'outcome' AS outcome,
      count(*) AS n, count(*) FILTER (WHERE (properties->>'fallback')::boolean) AS fallback
    FROM ai_analytics_events
    WHERE name = 'ai_request_finished'
      AND occurred_at >= clock_timestamp() - make_interval(days => ${days}::int)
      AND (${labId}::int IS NULL OR lab_id = ${labId}::int)
    GROUP BY 1`;
  const [outbox] = await db.$queryRaw`SELECT count(*) AS pending,
      count(*) FILTER (WHERE retry_count > 0) AS failing,
      COALESCE(EXTRACT(EPOCH FROM clock_timestamp() - min(occurred_at)), 0)::bigint AS oldest
    FROM ai_event_outbox WHERE exported_at IS NULL`;
  return summarizeMetrics({
    days,
    labId,
    funnel,
    feedbackRows,
    viewedAnswers: viewedAnswers?.n,
    outcomeRows,
    outbox,
  });
}

// Pure shaping, kept separate so the rules for warnings are unit tested.
function summarizeMetrics({
  days,
  labId,
  funnel = {},
  feedbackRows = [],
  viewedAnswers,
  outcomeRows = [],
  outbox = {},
}) {
  const n = (value) => Number(value || 0);
  const feedback = {
    total: 0,
    helpful: 0,
    unhelpful: 0,
    viewedAnswers: n(viewedAnswers),
    reasons: {},
  };
  for (const row of feedbackRows) {
    const count = n(row.n);
    feedback.total += count;
    if (row.helpful) feedback.helpful += count;
    else {
      feedback.unhelpful += count;
      feedback.reasons[row.reason] = (feedback.reasons[row.reason] || 0) + count;
    }
  }
  const outcomes = {};
  let fallback = 0;
  for (const row of outcomeRows) {
    if (row.outcome) outcomes[row.outcome] = n(row.n);
    fallback += n(row.fallback);
  }
  const missing = {
    acceptedWithoutPanel: n(funnel.accepted_without_panel),
    viewedWithoutAccepted: n(funnel.viewed_without_accepted),
    unattributedEvents: n(funnel.unattributed),
    pendingExport: n(outbox.pending),
    failingExport: n(outbox.failing),
    oldestPendingSeconds: n(outbox.oldest),
  };
  const sample = {
    actors: n(funnel.actors),
    attempts: n(funnel.attempts),
    events: n(funnel.events),
  };
  const warnings = [];
  if (sample.attempts < SMALL_SAMPLE_ATTEMPTS) warnings.push('SMALL_SAMPLE');
  if (feedback.total < SMALL_FEEDBACK_SAMPLE) warnings.push('SMALL_FEEDBACK_SAMPLE');
  if (missing.acceptedWithoutPanel || missing.viewedWithoutAccepted)
    warnings.push('CLIENT_EVENTS_MISSING');
  if (missing.unattributedEvents) warnings.push('UNATTRIBUTED_EVENTS');
  if (missing.failingExport) warnings.push('EXPORT_FAILING');
  if (missing.pendingExport && missing.oldestPendingSeconds > 300) warnings.push('EXPORT_BACKLOG');
  return {
    window: { days, labId, recoveryMinutes: RECOVERY_WINDOW_MINUTES },
    sample,
    funnel: [
      { step: 'panel', attempts: n(funnel.panel) },
      { step: 'accepted', attempts: n(funnel.accepted) },
      { step: 'viewed', attempts: n(funnel.viewed) },
      { step: 'recovered', attempts: n(funnel.recovered) },
    ],
    feedback,
    outcomes: { ...outcomes, fallback },
    missing,
    warnings,
  };
}

module.exports = {
  actorKey,
  analyticsExporter,
  analyticsMetrics,
  analyticsName,
  analyticsService,
  buildAnalyticsRow,
  checkTransitions,
  derivedEventId,
  feedbackEvent,
  hasAiConversation,
  insertAnalyticsRow,
  latencyBucket,
  parseTrack,
  recordCheckTransitions,
  REASONS,
  sanitizeProperties,
  summarizeMetrics,
};
