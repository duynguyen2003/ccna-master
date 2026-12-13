// QA-01: only the owned, disposable database created by test-ai-lab-storage.cjs.
// Every scenario counts calls on a fake vendor, so the proof is "how many times
// the model would have run (and been paid for)", not how many DB rows exist.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const target = new URL(process.env.AI_TEST_DATABASE_URL || 'http://invalid');
assert.equal(target.hostname, '127.0.0.1');
assert.match(target.pathname, /^\/ai_lab_be01_(fresh|upgrade)_[a-f0-9]+$/);
Object.assign(process.env, {
  DATABASE_URL: target.toString(),
  LAB_AI_MODE: 'deterministic',
  AI_ENVIRONMENT: 'qa01',
  AI_RECOVERY_EPOCH: 'epoch_qa01',
  AI_OWNER_SECRET: 'qa01-owner-secret-at-least-32-characters',
  AI_SERVICE_SECRET: 'qa01-service-secret-at-least-32-characters',
});
const express = require('express');
const jwt = require('jsonwebtoken');
const { VERSION, schemas } = require('@ccna/shared/aiLabContract');
const engine = require('@ccna/shared/simulation/networkEngine');
const { getPrisma, disconnectDatabase } = require('../../backend/src/config/database');
const { labs } = require('../fixtures/labs/disc03');
const { publicMetadata } = require('./snapshot');
const { leases } = require('./leases');
const { receipts } = require('./receipts');
const { createWorker } = require('../workers/aiWorker');
const { fakePrepare } = require('../tests/helpers/fakeWorker.cjs');

const SECRET = 'qa01-http-test-only';
const ENV = 'qa01';

test('QA-01 permissions, duplicates, state changes and cost with a counted fake vendor', async (t) => {
  const db = getPrisma();
  const config = require('./fixtures/worker-config.cjs')();
  const queue = leases(db, config);
  const results = receipts(db, config);
  const limits = {
    userMinute: 100,
    userDay: 100,
    globalDayMicros: 100000,
    globalMonthMicros: 100000,
    maxCostMicros: 20,
    globalConcurrency: 4,
    versions: { ...config.providers['synthetic-paid'].versions, appCommit: '0'.repeat(40) },
  };
  // Two independent HTTP servers sharing PostgreSQL, like two backend replicas.
  const servers = [];
  for (let n = 0; n < 2; n++) {
    const app = express();
    app.use('/internal/v1/ai', require('../routes/aiInternal')(db, config));
    app.use(express.json());
    app.use(
      '/api/lab-attempts/:attemptId/ai',
      require('./middleware').aiAccessMiddleware(db, ENV, SECRET),
      require('../routes/aiLab')(db, config)
    );
    servers.push(
      await new Promise((resolve) => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      })
    );
  }
  const base = (n) => `http://127.0.0.1:${servers[n % 2].address().port}`;

  // The fake vendor. `calls` grows only when a permit was granted and the model
  // would really run; `before` lets a scenario act while "generation" is happening.
  const vendor = { calls: [], mode: 'good', before: null, crash: false };
  let route = 0;
  function analyze(input, tokens) {
    const internal = `${base(route++)}/internal/v1/ai/provider-calls/${input.callId}`;
    const binding = schemas.ClaimRequest.parse({
      contractVersion: VERSION,
      requestId: input.requestId,
      callId: input.callId,
      contextHash: input.contextHash,
      leaseVersion: input.leaseVersion,
    });
    const send = async (operation, method, body, token) => {
      const response = await fetch(`${internal}/${operation}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-AI-Contract-Version': VERSION,
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`AI_INTERNAL_CALL_REJECTED_${response.status}`);
      return response.json();
    };
    return (async () => {
      await send('claim', 'POST', binding, tokens.claimToken);
      vendor.calls.push(input.callId);
      if (vendor.before) await vendor.before(input);
      if (vendor.crash) throw new Error('VENDOR_CONNECTION_LOST');
      const output = {
        summary: 'QA01 synthetic answer',
        claimType: 'INSUFFICIENT_CONTEXT',
        evidenceIds: vendor.mode === 'invalid' ? ['fabricated_evidence'] : [],
        nextSteps: [],
        verification: 'Check the lab',
        hintLevel: 1,
      };
      const saved = schemas.ReceiptResponse.parse(
        await send(
          'receipt',
          'PUT',
          {
            ...binding,
            outcome: 'RECEIVED',
            providerRequestId: 'qa01-provider',
            usage: { status: 'FINAL', inputTokens: 2, outputTokens: 3, reasoningTokens: 0 },
            versions: input.versions,
            finishReason: 'stop',
            output,
          },
          tokens.receiptToken
        )
      );
      return {
        contractVersion: VERSION,
        callId: input.callId,
        contextHash: input.contextHash,
        receiptHash: saved.data.receiptHash,
      };
    })();
  }
  const errors = [];
  const workers = [0, 1].map((n) =>
    createWorker(db, config, {
      workerId: `qa01_worker_${n}`,
      prepare: fakePrepare,
      analyze,
      onError: (error) => errors.push(error.code || error.message),
    })
  );
  const reset = () => {
    vendor.calls = [];
    vendor.mode = 'good';
    vendor.before = null;
    vendor.crash = false;
    errors.length = 0;
  };
  // Drain the queue with both workers racing until neither finds work.
  async function drain() {
    for (let round = 0; round < 20; round++) {
      const worked = await Promise.all(workers.map((w) => w.tick()));
      if (!worked.some(Boolean)) return;
    }
    assert.fail('queue did not drain');
  }

  let lab;
  const fixture = labs[0];
  const eligible = [];
  async function user() {
    const row = await db.user.create({
      data: {
        email: `${randomUUID()}@example.invalid`,
        passwordHash: 'not-real',
        fullName: 'QA01 synthetic',
      },
    });
    eligible.push(row.id);
    await db.aiRuntimePolicy.update({
      where: { environment: ENV },
      data: { eligibilityRules: { userIds: eligible, labIds: [lab.id] } },
    });
    return { id: row.id, sessionVersion: row.sessionVersion };
  }
  function attempt(owner) {
    return db.labAttempt.create({
      data: {
        userId: owner.id,
        labId: lab.id,
        simulatorVersion: fixture.simulatorVersion,
        deviceState: engine.initial(fixture.initialState),
        definition: fixture,
        publicMetadata: publicMetadata(lab, fixture),
        publicMetadataProvenance: 'CAPTURED_AT_ATTEMPT_START',
        publicMetadataCapturedAt: new Date(),
      },
    });
  }
  const body = (overrides = {}) => ({
    contractVersion: VERSION,
    clientRequestId: randomUUID(),
    intent: 'NEXT_STEP',
    expectedRevision: 0,
    conversationEpoch: 0,
    recoveryEpoch: 'epoch_qa01',
    message: 'QA01 help',
    ...overrides,
  });
  async function http(n, principal, attemptId, path, method = 'GET', payload) {
    const response = await fetch(`${base(n)}/api/lab-attempts/${attemptId}/ai${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${jwt.sign(principal, SECRET, { expiresIn: 3600 })}`,
        'Content-Type': 'application/json',
        'X-AI-Contract-Version': VERSION,
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    return { status: response.status, value: await response.json() };
  }
  const ask = (n, principal, attemptId, payload = body()) =>
    http(n, principal, attemptId, '/requests', 'POST', payload);
  async function userDay(principal) {
    return db.aiQuotaBucket.findFirst({
      where: {
        scopeType: 'USER_DAY',
        reservations: { some: { request: { userId: principal.id } } },
      },
    });
  }
  const answers = (requestId) => db.aiMessage.count({ where: { requestId, role: 'ASSISTANT' } });
  const dispatched = (requestId) =>
    db.aiProviderCall.count({ where: { requestId, state: { not: 'PLANNED' } } });
  const attemptFingerprint = async (id) => {
    const row = await db.labAttempt.findUnique({ where: { id } });
    return {
      deviceState: row.deviceState,
      status: row.status,
      score: row.score,
      feedback: row.feedback,
      bestScore: row.bestScore,
      submittedAt: row.submittedAt,
      updatedAt: row.updatedAt,
      commands: await db.labCommand.count({ where: { attemptId: id } }),
    };
  };

  try {
    lab = await db.lab.create({
      data: {
        title: fixture.title,
        objective: fixture.objective,
        labType: 'CLI_SIMULATION',
        status: 'PUBLISHED',
        initialState: fixture.initialState,
        gradingSpec: fixture.gradingSpec,
      },
    });
    await db.aiRuntimePolicy.create({
      data: {
        environment: ENV,
        admissionEnabled: true,
        dispatchEnabled: true,
        providerConfigId: 'synthetic-paid',
        limits,
        eligibilityRules: { userIds: [], labIds: [lab.id] },
      },
    });

    await t.test(
      'a double-clicked question across two servers and two workers runs the model once, charges once and leaves the attempt untouched',
      async () => {
        reset();
        const me = await user();
        const a = await attempt(me);
        const before = await attemptFingerprint(a.id);
        const payload = body();
        const replies = await Promise.all(
          Array.from({ length: 10 }, (_, n) => ask(n, me, a.id, payload))
        );
        const ids = new Set(replies.map((r) => r.value.data?.requestId));
        assert.deepEqual(
          [...new Set(replies.map((r) => r.status))].every((s) => s === 200 || s === 202),
          true,
          JSON.stringify(replies.map((r) => r.status))
        );
        assert.equal(ids.size, 1);
        const [id] = ids;
        await drain();
        assert.equal(vendor.calls.length, 1, JSON.stringify(errors));
        assert.equal((await db.aiRequest.findUnique({ where: { id } })).status, 'COMPLETED');
        assert.equal(await answers(id), 1);
        assert.equal(await dispatched(id), 1);
        const bucket = await userDay(me);
        assert.equal(bucket.usedUnits, 1);
        assert.equal(bucket.reservedUnits, 0);
        assert.equal(bucket.spentMicros, 5n);
        // Retrying the same click after completion replays, never re-runs.
        const replay = await ask(1, me, a.id, payload);
        assert.equal(replay.value.data.requestId, id);
        assert.equal(replay.value.data.status, 'COMPLETED');
        await drain();
        assert.equal(vendor.calls.length, 1);
        assert.deepEqual(await attemptFingerprint(a.id), before);
      }
    );

    await t.test(
      'learners racing for a shared budget: the model runs only for admitted requests and spend stays under the cap',
      async () => {
        reset();
        // Room for exactly two reservations of maxCostMicros (20) today.
        const spentToday = (
          await db.aiQuotaBucket.findFirst({ where: { scopeType: 'GLOBAL_DAY', scopeKey: ENV } })
        ).spentMicros;
        await db.aiRuntimePolicy.update({
          where: { environment: ENV },
          data: { limits: { ...limits, globalDayMicros: Number(spentToday) + 40 } },
        });
        try {
          const learners = [];
          for (let n = 0; n < 6; n++) {
            const me = await user();
            learners.push({ me, a: await attempt(me) });
          }
          const replies = await Promise.all(learners.map(({ me, a }, n) => ask(n, me, a.id)));
          const admitted = replies.filter((r) => r.status === 202 || r.status === 200);
          const refused = replies.filter((r) => r.status >= 400);
          assert.equal(admitted.length, 2, JSON.stringify(replies.map((r) => r.status)));
          for (const r of refused) assert.equal(r.value.error.code, 'AI_BUDGET_PAUSED');
          await drain();
          assert.equal(vendor.calls.length, 2, JSON.stringify(errors));
          const day = await db.aiQuotaBucket.findFirst({
            where: { scopeType: 'GLOBAL_DAY', scopeKey: ENV },
          });
          assert.equal(day.spentMicros - spentToday, 10n);
          assert.equal(day.reservedMicros, 0n);
          assert.ok(day.spentMicros + day.reservedMicros <= day.limitMicros);
        } finally {
          await db.aiRuntimePolicy.update({ where: { environment: ENV }, data: { limits } });
        }
      }
    );

    // Learners own their attempts; shared attempts (members) were removed on 13/12/2026.
    async function loseAccess(change, learner) {
      if (change === 'session-revoked')
        await db.user.update({
          where: { id: learner.id },
          data: { sessionVersion: { increment: 1 } },
        });
      else if (change === 'account-disabled')
        await db.user.update({ where: { id: learner.id }, data: { isActive: false } });
      else {
        eligible.splice(eligible.indexOf(learner.id), 1);
        await db.aiRuntimePolicy.update({
          where: { environment: ENV },
          data: { eligibilityRules: { userIds: eligible, labIds: [lab.id] } },
        });
      }
    }

    await t.test(
      'a session revoked, an account disabled or a learner removed from the cohort while queued never reaches the model and gets the unit back',
      async () => {
        for (const change of ['session-revoked', 'account-disabled', 'cohort-removed']) {
          reset();
          const learner = await user();
          const a = await attempt(learner);
          const reply = await ask(0, learner, a.id);
          assert.equal(reply.status, 202, JSON.stringify(reply.value));
          const id = reply.value.data.requestId;
          await loseAccess(change, learner);
          await drain();
          await queue.reap();
          assert.equal(vendor.calls.length, 0, `${change}: ${JSON.stringify(errors)}`);
          const row = await db.aiRequest.findUnique({ where: { id } });
          assert.ok(!['QUEUED', 'RUNNING', 'COMPLETED'].includes(row.status), row.status);
          assert.equal(await answers(id), 0);
          assert.equal(await dispatched(id), 0);
          const bucket = await userDay(learner);
          assert.equal(bucket.usedUnits, 0, change);
          assert.equal(bucket.reservedUnits, 0, change);
          assert.equal(bucket.spentMicros, 0n, change);
          assert.equal(bucket.reservedMicros, 0n, change);
        }
      }
    );

    await t.test(
      'access lost while the model is generating: paid once, no answer published, never re-run',
      async () => {
        for (const change of ['session-revoked', 'account-disabled']) {
          reset();
          const learner = await user();
          const a = await attempt(learner);
          const id = (await ask(1, learner, a.id)).value.data.requestId;
          vendor.before = () => loseAccess(change, learner);
          await drain();
          vendor.before = null;
          await queue.reap();
          await drain();
          assert.equal(vendor.calls.length, 1, change);
          const row = await db.aiRequest.findUnique({ where: { id } });
          assert.equal(row.status, 'REVOKED', change);
          assert.equal(await answers(id), 0, change);
          const call = await db.aiProviderCall.findFirst({ where: { requestId: id } });
          assert.equal(call.receiptPayload, null);
          const bucket = await userDay(learner);
          assert.equal(bucket.spentMicros, 5n, `${change}: real spend is kept`);
          assert.equal(bucket.reservedMicros, 0n, change);
        }
      }
    );

    await t.test(
      "another learner cannot ask on, read or follow someone else's attempt, even with a legacy members value",
      async () => {
        reset();
        const owner = await user();
        const other = await user();
        const a = await attempt(owner);
        const id = (await ask(0, owner, a.id)).value.data.requestId;
        await db.labAttempt.update({ where: { id: a.id }, data: { members: [other.id] } });
        for (const path of ['/requests', `/requests/${id}`, '/messages'])
          assert.equal(
            (
              await http(
                1,
                other,
                a.id,
                path,
                path === '/requests' ? 'POST' : 'GET',
                path === '/requests' ? body() : undefined
              )
            ).status,
            404,
            path
          );
        await drain();
        assert.equal(vendor.calls.length, 1);
        assert.equal(await db.aiRequest.count({ where: { userId: other.id } }), 0);
      }
    );

    await t.test(
      'the learner keeps working while queued: the answer is tied to the asked revision, marked stale and the attempt is not changed by AI',
      async () => {
        reset();
        const me = await user();
        const a = await attempt(me);
        const payload = body();
        const id = (await ask(0, me, a.id, payload)).value.data.requestId;
        // Simulate a CLI command landing between admission and the model run.
        const moved = { ...a.deviceState, revision: a.deviceState.revision + 1 };
        await db.labAttempt.update({ where: { id: a.id }, data: { deviceState: moved } });
        // T-IDEM-03: a network retry of the same click returns the original request
        // before any stale check, instead of failing or creating a second one.
        const retry = await ask(1, me, a.id, payload);
        assert.ok([200, 202].includes(retry.status), JSON.stringify(retry.value));
        assert.equal(retry.value.data.requestId, id);
        const before = await attemptFingerprint(a.id);
        await drain();
        assert.equal(vendor.calls.length, 1, JSON.stringify(errors));
        const read = await http(1, me, a.id, `/requests/${id}`);
        assert.equal(read.status, 200);
        assert.equal(read.value.data.status, 'COMPLETED');
        assert.equal(read.value.data.sourceRevision, 0);
        assert.equal(read.value.data.currentRevision, 1);
        assert.equal(read.value.data.stale, true);
        assert.deepEqual(await attemptFingerprint(a.id), before);
        // A new question against the old revision is refused before any cost.
        const old = await ask(0, me, a.id, body({ expectedRevision: 0 }));
        assert.equal(old.status, 409);
        assert.equal(old.value.error.code, 'AI_STALE_CONTEXT');
        await drain();
        assert.equal(vendor.calls.length, 1);
      }
    );

    await t.test(
      'a broken model answer is paid for once, never shown and never retried',
      async () => {
        reset();
        vendor.mode = 'invalid';
        const me = await user();
        const a = await attempt(me);
        const id = (await ask(0, me, a.id)).value.data.requestId;
        await drain();
        await queue.reap();
        await drain();
        assert.equal(vendor.calls.length, 1, JSON.stringify(errors));
        const read = await http(1, me, a.id, `/requests/${id}`);
        assert.equal(read.value.data.status, 'FAILED');
        assert.equal(read.value.data.result, null);
        assert.ok(!JSON.stringify(read.value).includes('QA01 synthetic answer'));
        assert.equal(await answers(id), 0);
        const bucket = await userDay(me);
        assert.equal(bucket.spentMicros, 5n);
        assert.equal(bucket.usedUnits, 0);
      }
    );

    await t.test(
      'a vendor connection lost after the permit is never re-dispatched, even after the lease expires',
      async () => {
        reset();
        vendor.crash = true;
        const me = await user();
        const a = await attempt(me);
        const id = (await ask(0, me, a.id)).value.data.requestId;
        await drain();
        vendor.crash = false;
        await db.aiRequest.update({
          where: { id },
          data: { leaseExpiresAt: new Date(Date.now() - 1000) },
        });
        for (let n = 0; n < 3; n++) {
          await queue.reap();
          await drain();
        }
        assert.equal(vendor.calls.length, 1, JSON.stringify(errors));
        assert.equal(await dispatched(id), 1);
        // Without a receipt the money stays reserved (unknown cost), not refunded or doubled.
        const bucket = await userDay(me);
        assert.equal(bucket.spentMicros, 0n);
        assert.equal(bucket.reservedMicros, 20n);
        await results.cancel(id, me, a.id);
      }
    );
  } finally {
    for (const server of servers) await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
  }
});
