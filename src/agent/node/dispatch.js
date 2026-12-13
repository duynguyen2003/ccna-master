/* global BigInt */
const { randomUUID } = require('node:crypto');
const { VERSION, schemas } = require('@ccna/shared/aiLabContract');
const { fitBoundary } = require('./context');
const { fail, limitsOf, hasUnlimitedUsage } = require('./quota');
const { locked, eligible, fenced } = require('./lifecycle');
const { costOf } = require('./settlement');
const localBudget = require('./localGeminiBudget');
function dispatch(prisma, config) {
  const { environment, recoveryEpoch, providers = {} } = config;
  function providerFor(c) {
    const p = providers[c.policy?.providerConfigId];
    if (
      !config.enabled ||
      !eligible(c) ||
      !c.policy.dispatchEnabled ||
      !p ||
      (p.provider === 'gemini' && !p.dispatchEnabled) ||
      c.row.recoveryEpoch !== recoveryEpoch ||
      c.row.deadlineAt <= c.now
    )
      throw fail('AI_DISABLED');
    for (const [key, value] of Object.entries(p.versions))
      if (c.row.versions[key] !== value) throw fail('AI_DISABLED');
    if (c.row.versions.policyVersion !== String(c.policy.version)) throw fail('AI_DISABLED');
    if (
      costOf(p, {
        status: 'FINAL',
        inputTokens: p.caps.maxInputTokens,
        outputTokens: p.caps.maxOutputTokens,
        reasoningTokens: p.caps.maxReasoningTokens,
      }) > c.row.maxCostMicros
    )
      throw fail('AI_BUDGET_PAUSED');
    return p;
  }
  // Reservations still fit the current policy limits (unless local unlimited admin-test).
  async function assertBudget(tx, c) {
    const reservations = await tx.aiReservation.findMany({
      where: { requestId: c.row.id },
      include: { bucket: true },
    });
    const limits = limitsOf(c.policy);
    const unlimited = hasUnlimitedUsage(config, environment);
    if (
      c.row.maxCostMicros > BigInt(limits.maxCostMicros) ||
      reservations.length !== 3 ||
      reservations.some(
        (r) =>
          r.status !== 'RESERVED' ||
          r.costMicros !== c.row.maxCostMicros ||
          r.bucket.reservedMicros < r.costMicros ||
          r.bucket.spentMicros + r.bucket.reservedMicros > r.bucket.limitMicros ||
          (!unlimited &&
            ((r.bucket.scopeType === 'GLOBAL_DAY' &&
              r.bucket.spentMicros + r.bucket.reservedMicros > BigInt(limits.globalDayMicros)) ||
              (r.bucket.scopeType === 'GLOBAL_MONTH' &&
                r.bucket.spentMicros + r.bucket.reservedMicros >
                  BigInt(limits.globalMonthMicros)) ||
              (r.bucket.scopeType === 'USER_DAY' &&
                r.bucket.usedUnits + r.bucket.reservedUnits > limits.userDay)))
      )
    )
      throw fail('AI_BUDGET_PAUSED');
  }
  // Budget and capacity checks and the execution slot, inside the planning locks. The call
  // stays PLANNED: claim() rechecks eligibility and budget, then dispatches once.
  async function authorize(tx, c, call, body) {
    // A re-plan of the same request (new lease) gives back the slot it held before.
    await tx.aiExecutionSlot.updateMany({
      where: { requestId: c.row.id },
      data: { requestId: null, callId: null, acquiredAt: null, expiresAt: null },
    });
    const p = providerFor(c);
    if (!call.analyzeInput || new Date(call.analyzeInput.deadlineAt) <= c.now)
      throw fail('AI_LEASE_LOST');
    await assertBudget(tx, c);
    const capacity = c.policy.limits?.globalConcurrency;
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 128)
      throw fail('AI_DISABLED');
    if (
      (await tx.aiExecutionSlot.count({ where: { environment, requestId: { not: null } } })) >=
      capacity
    )
      throw fail('AI_CAPACITY_EXHAUSTED');
    // Provision only idle slot rows, never remove occupied rows when lowering capacity.
    for (let slotNumber = 0; slotNumber < capacity; slotNumber++)
      await tx.aiExecutionSlot.upsert({
        where: { environment_slotNumber: { environment, slotNumber } },
        create: { environment, slotNumber },
        update: {},
      });
    const slots = await tx.$queryRaw`SELECT slot_number FROM ai_execution_slots
        WHERE environment = ${environment} AND slot_number < ${capacity} AND request_id IS NULL
        ORDER BY slot_number FOR UPDATE SKIP LOCKED LIMIT 1`;
    if (!slots.length) throw fail('AI_CAPACITY_EXHAUSTED');
    if (p.localLedgerFile) {
      try {
        localBudget.available(p.localLedgerFile);
      } catch {
        throw fail('AI_BUDGET_PAUSED');
      }
    }
    const deadlineAt = new Date(call.analyzeInput.deadlineAt);
    await tx.aiExecutionSlot.update({
      where: { environment_slotNumber: { environment, slotNumber: slots[0].slot_number } },
      data: {
        requestId: c.row.id,
        callId: call.id,
        leaseVersion: body.leaseVersion,
        acquiredAt: c.now,
        expiresAt: new Date(+deadlineAt + 5000),
      },
    });
    return deadlineAt;
  }
  return {
    // Planning reads quota buckets but never changes them, so it skips the admission lock.
    plan(requestId, workerId, leaseVersion, prepared) {
      return locked(
        prisma,
        environment,
        requestId,
        async (tx, c) => {
          fenced(c, workerId, leaseVersion);
          const p = providerFor(c);
          if (p.localLedgerFile) {
            try {
              localBudget.available(p.localLedgerFile);
            } catch {
              throw fail('AI_BUDGET_PAUSED');
            }
          }
          if (c.row.sourceRevision === null) throw fail('AI_INVALID_REQUEST');
          if (c.call && c.call.state !== 'PLANNED') throw fail('AI_DISPATCH_ALREADY_CLAIMED');
          const callId = c.call?.id || randomUUID();
          const input = fitBoundary(
            {
              ...prepared,
              contractVersion: VERSION,
              requestId,
              callId,
              contextHash: c.row.contextHash,
              leaseVersion,
              deadlineAt: new Date(
                Math.min(+c.row.deadlineAt, +c.now + (p.executionWindowMs || 20000))
              ).toISOString(),
              providerConfigId: c.policy.providerConfigId,
              versions: c.row.versions,
              policy: {
                effectiveHintLevel: c.row.effectiveHintLevel,
                ...p.caps,
                // Only a provider that declares the bounded 503 retry may call twice.
                maxProviderCalls: p.caps.maxProviderCalls ?? 1,
                maxCostMicros: Number(c.row.maxCostMicros),
              },
            },
            p
          );
          if (
            input.context.sourceRevision !== c.row.sourceRevision ||
            input.request.intent !== c.row.intent
          )
            throw fail('AI_INVALID_REQUEST');
          await tx.aiProviderCall.upsert({
            where: { requestId_stepIndex: { requestId, stepIndex: 0 } },
            create: {
              id: callId,
              requestId,
              contextHash: c.row.contextHash,
              leaseVersion,
              provider: p.provider,
              model: p.versions.modelVersion,
              priceVersion: p.versions.priceVersion,
              maxCostMicros: c.row.maxCostMicros,
              analyzeInput: input,
            },
            update: { leaseVersion, analyzeInput: input },
          });
          // Reserve the slot while the planning locks are held, so claim() needs no locks.
          // Until claim() the call is PLANNED: any failure still refunds and frees the slot.
          const call = await tx.aiProviderCall.findUnique({
            where: { requestId_stepIndex: { requestId, stepIndex: 0 } },
          });
          await authorize(tx, { ...c, call }, call, {
            requestId,
            callId: call.id,
            contextHash: call.contextHash,
            leaseVersion,
          });
          return input;
        },
        { quota: false }
      );
    },
    // Python's last step before generation. Planning reserved the slot under the lifecycle
    // locks; this small transaction holds the policy row FOR SHARE (claims still run in
    // parallel) and the request row, rechecks the kill switch, eligibility (account,
    // cohort, membership) and budget, then flips the call from PLANNED to DISPATCHED
    // exactly once. A repeat gets 409. The shared policy lock makes a concurrent disable
    // wait for this claim or, if it commits first, makes this claim see it.
    async claim(binding) {
      const body = schemas.ClaimRequest.parse(binding);
      let ledger = null;
      try {
        return await prisma.$transaction(
          async (tx) => {
            // Same order as lifecycle.locked(): policy, then request.
            await tx.$queryRaw`SELECT environment FROM ai_runtime_policies WHERE environment = ${environment} FOR SHARE`;
            await tx.$queryRaw`SELECT id FROM ai_requests WHERE id = ${body.requestId}::uuid FOR UPDATE`;
            const row = await tx.aiRequest.findUnique({ where: { id: body.requestId } });
            const call = await tx.aiProviderCall.findUnique({ where: { id: body.callId } });
            if (
              !row ||
              !call ||
              call.requestId !== body.requestId ||
              call.contextHash !== body.contextHash ||
              call.leaseVersion !== body.leaseVersion ||
              !call.analyzeInput
            )
              throw fail('AI_LEASE_LOST');
            if (call.state !== 'PLANNED') throw fail('AI_DISPATCH_ALREADY_CLAIMED');
            const [policy, user, attempt, conversation] = [
              await tx.aiRuntimePolicy.findUnique({ where: { environment } }),
              row.userId ? await tx.user.findUnique({ where: { id: row.userId } }) : null,
              row.attemptId
                ? await tx.labAttempt.findUnique({
                    where: { id: row.attemptId },
                    include: { lab: true },
                  })
                : null,
              row.conversationId
                ? await tx.aiConversation.findUnique({ where: { id: row.conversationId } })
                : null,
            ];
            // Lease and deadline are compared with the DB clock in the guarded UPDATE below.
            const c = { row, call, policy, user, attempt, conversation, now: new Date(0) };
            const p = providerFor(c);
            await assertBudget(tx, c);
            if (p.localLedgerFile) {
              try {
                ledger = {
                  id: localBudget.reserve(p.localLedgerFile, Date.now(), body),
                  file: p.localLedgerFile,
                };
              } catch {
                throw fail('AI_BUDGET_PAUSED');
              }
            }
            const changed = await tx.$executeRaw`UPDATE ai_provider_calls c
              SET state = 'DISPATCHED', dispatched_at = clock_timestamp()
              WHERE c.id = ${body.callId}::uuid AND c.state = 'PLANNED'
                AND c.lease_version = ${body.leaseVersion}
                AND EXISTS (SELECT 1 FROM ai_requests r WHERE r.id = c.request_id
                  AND r.status = 'RUNNING' AND r.lease_version = ${body.leaseVersion}
                  AND r.lease_expires_at > clock_timestamp()
                  AND r.deadline_at > clock_timestamp())
                AND EXISTS (SELECT 1 FROM ai_execution_slots s
                  WHERE s.environment = ${environment}
                  AND s.request_id = c.request_id AND s.call_id = c.id)`;
            if (!changed) throw fail('AI_LEASE_LOST');
            await tx.aiEventOutbox.create({
              data: {
                type: 'AI_PROVIDER_DISPATCHED',
                payload: { requestId: row.id, callId: call.id },
              },
            });
            return schemas.ClaimResponse.parse({
              contractVersion: VERSION,
              data: {
                callId: call.id,
                contextHash: call.contextHash,
                leaseVersion: call.leaseVersion,
                dispatchAuthorized: true,
                deadlineAt: new Date(call.analyzeInput.deadlineAt).toISOString(),
              },
            });
          },
          { timeout: 15000, maxWait: 10000 }
        );
      } catch (error) {
        // The ledger counts only calls that were actually allowed to run.
        if (ledger) localBudget.finish(ledger.id, { status: 'REJECTED' }, ledger.file);
        throw error;
      }
    },
  };
}
module.exports = { dispatch };
