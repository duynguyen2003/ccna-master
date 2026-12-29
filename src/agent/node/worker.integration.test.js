/* global BigInt */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fork } = require('node:child_process');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const jwt = require('jsonwebtoken');
const target = new URL(process.env.AI_TEST_DATABASE_URL || 'http://invalid');
assert.equal(target.hostname, '127.0.0.1');
assert.match(target.pathname, /^\/ai_lab_be01_(fresh|upgrade)_[a-f0-9]+$/);
Object.assign(process.env, {
  DATABASE_URL: target.toString(),
  JWT_SECRET: 'be04-user-test-only',
  LAB_AI_MODE: 'deterministic',
  AI_ENVIRONMENT: 'be04',
  AI_STATUS_STREAM_ENABLED: 'true',
  AI_RECOVERY_EPOCH: 'epoch_be04',
  AI_OWNER_SECRET: 'synthetic-owner-secret-at-least-32-characters',
  AI_SERVICE_SECRET: 'synthetic-service-secret-at-least-32-characters',
});
const { getPrisma, disconnectDatabase } = require('../../backend/src/config/database');
const { createAccessToken } = require('../../backend/src/security/session');
const { serviceAuth } = require('./serviceAuth');
const { service } = require('./requests');
const { receipts } = require('./receipts');
const { dispatch } = require('./dispatch');
const { fakePrepare } = require('../tests/helpers/fakeWorker.cjs');
const { schemas, parseRequestResource } = require('@ccna/shared/aiLabContract');
const { labs } = require('../fixtures/labs/disc03');

test('BE-04 durable workers, permits and accounting on isolated PostgreSQL', async (t) => {
  const db = getPrisma();
  const config = require('./fixtures/worker-config.cjs')();
  const auth = serviceAuth(config.auth);
  const api = service(db, config);
  const results = receipts(db, config);
  const peers = [];
  async function spawn(portAttempts = 0) {
    const child = fork(path.join(__dirname, 'fixtures/worker-peer.cjs'), [], {
      env: process.env,
      execArgv: [],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      windowsHide: true,
    });
    const pending = new Map();
    const ready = await new Promise((resolve, reject) => {
      child.on('message', (message) => {
        if (message.ready) resolve(message);
        else {
          const slot = pending.get(message.id);
          if (slot) {
            pending.delete(message.id);
            if (message.error)
              slot.reject(Object.assign(new Error(message.error), { code: message.error }));
            else slot.resolve(message.value);
          }
        }
      });
      child.once('error', reject);
      child.once('exit', () => {
        reject(new Error('Peer exited'));
        for (const slot of pending.values()) slot.reject(new Error('Peer exited'));
        pending.clear();
      });
    });
    const base = `http://127.0.0.1:${ready.port}`;
    try {
      // Windows may allocate a Fetch-blocked ephemeral port (e.g. 6666).
      // Rebind before any business request, never retry claim/generation.
      const probe = await fetch(base, { redirect: 'error', signal: AbortSignal.timeout(2000) });
      await probe.arrayBuffer();
    } catch (error) {
      await stop({ child });
      if (error.cause?.message === 'bad port' && portAttempts < 7) return spawn(portAttempts + 1);
      throw error;
    }
    const peer = {
      child,
      base,
      pid: ready.pid,
      rpc(action, ...args) {
        return new Promise((resolve, reject) => {
          const id = randomUUID();
          pending.set(id, { resolve, reject });
          child.send({ id, action, args });
        });
      },
    };
    peers.push(peer);
    return peer;
  }
  async function stop(peer) {
    if (peer.child.exitCode !== null || peer.child.signalCode) return;
    await new Promise((resolve) => {
      peer.child.once('exit', resolve);
      peer.child.kill();
    });
  }
  let a;
  let b;
  let lab;
  const limits = {
    userMinute: 100,
    userDay: 100,
    globalDayMicros: 100000,
    globalMonthMicros: 100000,
    maxCostMicros: 20,
    globalConcurrency: 2,
    versions: { ...config.providers['synthetic-paid'].versions, appCommit: '0'.repeat(40) },
  };
  async function fresh(requestApi = api, environment = 'be04', usageLimits = limits) {
    const user = await db.user.create({
      data: {
        email: `${randomUUID()}@example.invalid`,
        fullName: 'BE04 synthetic',
        passwordHash: 'synthetic',
      },
    });
    const started = await fetch(`${a.base}/api/lab-attempts/labs/${lab.id}/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${createAccessToken(user)}` },
    });
    assert.equal(started.status, 201);
    const attemptId = (await started.json()).data.id;
    const policy = await db.aiRuntimePolicy.findUnique({ where: { environment } });
    await db.aiRuntimePolicy.update({
      where: { environment },
      data: {
        admissionEnabled: true,
        dispatchEnabled: true,
        limits: usageLimits,
        eligibilityRules: {
          userIds: [...policy.eligibilityRules.userIds, user.id],
          labIds: [lab.id],
        },
      },
    });
    const principal = { id: user.id, sessionVersion: user.sessionVersion };
    const body = {
      contractVersion: '1.0.0',
      clientRequestId: randomUUID(),
      intent: 'NEXT_STEP',
      expectedRevision: 0,
      conversationEpoch: 0,
      recoveryEpoch: 'epoch_be04',
      message: 'Synthetic help',
    };
    const created = await requestApi.create(principal, attemptId, body);
    const row = await db.aiRequest.findUnique({ where: { id: created.data.requestId } });
    assert.ok(
      +row.deadlineAt - +row.createdAt > 59000 && +row.deadlineAt - +row.createdAt < 61000,
      'DB deadline must be 60 seconds after creation, including non-UTC PostgreSQL sessions'
    );
    return { user, principal, attemptId, id: created.data.requestId, body };
  }
  async function plan(job, peer = a) {
    const row = await peer.rpc('claim');
    if (!row)
      assert.fail(
        JSON.stringify(
          await db.$queryRaw`SELECT
      created_at::text AS created, deadline_at::text AS deadline, clock_timestamp()::text AS now,
      extract(epoch FROM (deadline_at-clock_timestamp()))::text AS remaining
      FROM ai_requests WHERE id=${job.id}::uuid`
        )
      );
    assert.equal(row.id, job.id);
    return peer.rpc('plan', row.id);
  }
  const binding = (input) =>
    schemas.ClaimRequest.parse({
      contractVersion: '1.0.0',
      requestId: input.requestId,
      callId: input.callId,
      contextHash: input.contextHash,
      leaseVersion: input.leaseVersion,
    });
  const receiptFor = (input, overrides = {}) => ({
    ...binding(input),
    outcome: 'RECEIVED',
    providerRequestId: 'synthetic-provider-id',
    usage: { status: 'FINAL', inputTokens: 2, outputTokens: 3, reasoningTokens: 0 },
    versions: input.versions,
    finishReason: 'stop',
    output: {
      summary: 'Synthetic answer',
      claimType: 'INSUFFICIENT_CONTEXT',
      evidenceIds: [],
      nextSteps: [],
      verification: 'Check the lab',
      hintLevel: 1,
    },
    ...overrides,
  });
  async function internal(input, operation, body, peer = a, token) {
    const r = await fetch(
      `${peer.base}/internal/v1/ai/provider-calls/${input.callId}/${operation}`,
      {
        method: operation === 'claim' ? 'POST' : 'PUT',
        headers: {
          Authorization: `Bearer ${token || auth.sign(operation === 'claim' ? 'CLAIM' : 'RECEIPT', input, new Date(Date.now() + 60000))}`,
          'Content-Type': 'application/json',
          'X-AI-Contract-Version': '1.0.0',
        },
        body: JSON.stringify(body),
      }
    );
    const value = await r.json();
    if (r.status >= 400) schemas.ErrorResponse.parse(value);
    return { status: r.status, value };
  }
  async function expireLease(id) {
    await db.aiRequest.update({
      where: { id },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    });
  }
  async function expireExecution(input) {
    const call = await db.aiProviderCall.findUnique({ where: { id: input.callId } });
    await db.aiProviderCall.update({
      where: { id: call.id },
      data: {
        analyzeInput: {
          ...call.analyzeInput,
          deadlineAt: new Date(Date.now() - 6000).toISOString(),
        },
      },
    });
    await db.aiExecutionSlot.updateMany({
      where: { callId: call.id },
      data: {
        acquiredAt: new Date(Date.now() - 30000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
  }
  async function assertAccounting(id, cost, units, reserved = 0n) {
    const reservations = await db.aiReservation.findMany({
      where: { requestId: id },
      include: { bucket: true },
    });
    assert.equal(reservations.length, 3);
    for (const r of reservations) {
      assert.equal(r.bucket.spentMicros >= cost, true);
      assert.equal(r.bucket.reservedMicros >= reserved, true);
      if (r.bucket.scopeType === 'USER_DAY') {
        assert.equal(r.bucket.usedUnits, units);
        assert.equal(r.bucket.reservedUnits, 0);
        assert.equal(r.bucket.spentMicros, cost);
        assert.equal(r.bucket.reservedMicros, reserved);
      }
    }
  }
  try {
    a = await spawn();
    b = await spawn();
    assert.notEqual(a.pid, b.pid);
    const f = labs[0];
    lab = await db.lab.create({
      data: {
        title: f.title,
        labType: 'CLI_SIMULATION',
        status: 'PUBLISHED',
        initialState: f.initialState,
        gradingSpec: f.gradingSpec,
      },
    });
    await db.aiRuntimePolicy.create({
      data: {
        environment: 'be04',
        admissionEnabled: true,
        dispatchEnabled: true,
        providerConfigId: 'synthetic-paid',
        eligibilityRules: { userIds: [], labIds: [lab.id] },
        limits,
      },
    });

    await t.test(
      'SSE authorizes ownership, publishes only committed results and replays a terminal snapshot',
      async () => {
        const j = await fresh();
        const other = await fresh();
        await results.cancel(other.id);
        const path = `${a.base}/api/lab-attempts/${j.attemptId}/ai/requests/${j.id}/events`;
        const denied = await fetch(path, {
          headers: { Authorization: `Bearer ${createAccessToken(other.user)}` },
        });
        assert.equal(denied.status, 404);
        const headers = { Authorization: `Bearer ${createAccessToken(j.user)}` };
        const legacy = await fetch(path.replace('/events', ''), { headers });
        assert.equal((await legacy.json()).data.progress, undefined);
        const modern = await fetch(path.replace('/events', ''), {
          headers: { ...headers, 'X-AI-Progress': '1' },
        });
        assert.equal((await modern.json()).data.progress.phase, 'QUEUED');
        const response = await fetch(path, { headers, signal: AbortSignal.timeout(10000) });
        assert.equal(response.headers.get('content-type').split(';')[0], 'text/event-stream');
        const reader = response.body.getReader();
        const first = new TextDecoder().decode((await reader.read()).value);
        assert.match(first, /event: state/);
        assert.doesNotMatch(first, /Synthetic answer|"summary"/);
        await a.rpc('tick', 20);
        let received = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          received += new TextDecoder().decode(value);
        }
        assert.match(received, /event: result/);
        const row = await db.aiRequest.findUnique({ where: { id: j.id } });
        assert.equal(row.status, 'COMPLETED');
        assert.ok(row.streamVersion >= 4);
        const cursor = `${j.id}:${row.streamVersion}`;
        const replay = await fetch(path, {
          headers: { ...headers, 'Last-Event-ID': cursor },
          signal: AbortSignal.timeout(5000),
        });
        assert.match(await replay.text(), /event: result/);
        assert.equal(await db.aiProviderCall.count({ where: { requestId: j.id } }), 1);
        const saved = await api.read(j.principal, j.attemptId, 'id', j.id);
        assert.equal(saved.data.progress.unitStatus, 'CONSUMED');
      }
    );

    await t.test(
      'independent sweeper expires abandoned requests and releases the learner unit',
      async () => {
        const j = await fresh();
        await db.aiRequest.update({
          where: { id: j.id },
          data: {
            createdAt: new Date(Date.now() - 61000),
            deadlineAt: new Date(Date.now() - 1000),
          },
        });
        const abort = new AbortController();
        const { runSweeper } = require('../workers/aiSweeper');
        const task = runSweeper(db, config, {
          signal: abort.signal,
          intervalMs: 10,
          onError: (error) => {
            throw error;
          },
        });
        try {
          for (let i = 0; i < 40; i++) {
            const state = await api.read(j.principal, j.attemptId, 'id', j.id);
            if (state.data.status === 'EXPIRED') {
              assert.equal(state.data.progress.unitStatus, 'RELEASED');
              return;
            }
            await delay(25);
          }
          assert.fail('sweeper did not expire request');
        } finally {
          abort.abort();
          await task;
        }
      }
    );

    await t.test(
      'status and sweeping healthy work continue during an attempt write lock',
      async () => {
        const j = await fresh();
        await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${j.attemptId}, 0))::text`;
          assert.equal(
            (await api.read(j.principal, j.attemptId, 'id', j.id)).data.status,
            'QUEUED'
          );
          await b.rpc('reap');
        });
        assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'QUEUED');
        await results.cancel(j.id, j.principal, j.attemptId);
      }
    );

    await t.test(
      'DB clock is UTC-correct in non-UTC sessions and settlement uses original reserved windows',
      async () => {
        const { clock } = require('./lifecycle');
        await db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'Asia/Bangkok'");
          assert.ok(Math.abs(+(await clock(tx)) - Date.now()) < 3000);
          await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'America/Los_Angeles'");
          assert.ok(Math.abs(+(await clock(tx)) - Date.now()) < 3000);
        });
        const j = await fresh();
        const input = await plan(j);
        await internal(input, 'claim', binding(input));
        const r = await db.aiReservation.findFirst({
          where: { requestId: j.id, bucket: { scopeType: 'USER_DAY' } },
          include: { bucket: true },
        });
        await db.aiQuotaBucket.update({
          where: { id: r.bucketId },
          data: {
            windowStart: new Date(+r.bucket.windowStart - 86400000),
            windowEnd: r.bucket.windowStart,
          },
        });
        await internal(input, 'receipt', receiptFor(input));
        await results.finalize(j.id);
        await assertAccounting(j.id, 5n, 1);
        assert.equal(
          (await api.info(j.principal, j.attemptId, true)).data.quota.remaining,
          limits.userDay
        );
      }
    );

    await t.test(
      'two workers claim once; death before dispatch reclaims same call with a new fence',
      async () => {
        const j = await fresh();
        const claimed = await Promise.all([a.rpc('claim'), b.rpc('claim')]);
        assert.equal(claimed.filter(Boolean).length, 1);
        const owner = claimed[0] ? a : b;
        const old = await owner.rpc('plan', j.id);
        await stop(owner);
        await expireLease(j.id);
        const survivor = owner === a ? b : a;
        await survivor.rpc('reap');
        const again = await survivor.rpc('claim');
        assert.equal(again.leaseVersion, old.leaseVersion + 1);
        const next = await survivor.rpc('plan', j.id);
        assert.equal(next.callId, old.callId);
        assert.equal((await internal(old, 'claim', binding(old), survivor)).status, 409);
        await assert.rejects(survivor.rpc('heartbeat', j.id, old.leaseVersion), {
          code: 'AI_LEASE_LOST',
        });
        await assert.rejects(
          dispatch(db, config).plan(
            j.id,
            `peer_${owner.pid}`,
            old.leaseVersion,
            fakePrepare(again)
          ),
          { code: 'AI_LEASE_LOST' }
        );
        await results.cancel(j.id, j.principal, j.attemptId);
        await assertAccounting(j.id, 0n, 0);
        if (owner === a) a = await spawn();
        else b = await spawn();
      }
    );

    await t.test(
      '20 permit/receipt races through two HTTP replicas settle and publish once',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        const claims = await Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            internal(input, 'claim', binding(input), i % 2 ? a : b)
          )
        );
        assert.equal(claims.filter((r) => r.status === 200).length, 1);
        await assert.rejects(
          results.reconcile(j.id, 'too_early', {
            status: 'FINAL',
            inputTokens: 2,
            outputTokens: 3,
            reasoningTokens: 0,
          }),
          { code: 'AI_INVALID_REQUEST' }
        );
        assert.equal(
          claims.filter((r) => r.value.error?.code === 'AI_DISPATCH_ALREADY_CLAIMED').length,
          19
        );
        const receipt = receiptFor(input);
        const saved = await Promise.all(
          Array.from({ length: 20 }, (_, i) => internal(input, 'receipt', receipt, i % 2 ? a : b))
        );
        assert.ok(saved.every((r) => r.status === 200));
        assert.equal(new Set(saved.map((r) => r.value.data.receiptHash)).size, 1);
        // The first recorded receipt already finished the request in its transaction.
        const finalized = await Promise.all([a.rpc('finalize', j.id), b.rpc('finalize', j.id)]);
        assert.equal(finalized.filter(Boolean).length, 0);
        assert.equal(
          await db.aiMessage.count({ where: { requestId: j.id, role: 'ASSISTANT' } }),
          1
        );
        await assertAccounting(j.id, 5n, 1);
        const response = await api.read(j.principal, j.attemptId, 'id', j.id);
        parseRequestResource(response.data);
        assert.equal(response.data.responseMode, 'LLM');
        const conflict = await internal(input, 'receipt', { ...receipt, finishReason: 'changed' });
        assert.equal(conflict.value.error.code, 'AI_RECEIPT_CONFLICT');
        assert.equal(
          await db.aiEventOutbox.count({
            where: { type: 'AI_RECEIPT_CONFLICT', payload: { path: ['requestId'], equals: j.id } },
          }),
          1
        );
        assert.equal(
          await db.aiEventOutbox.count({
            where: { type: 'AI_REQUEST_COMPLETED', payload: { path: ['requestId'], equals: j.id } },
          }),
          1
        );
      }
    );

    await t.test(
      'receipt survives worker death and lost analyze ACK; reaper finalizes without generation',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        assert.equal((await internal(input, 'claim', binding(input))).status, 200);
        assert.equal((await internal(input, 'receipt', receiptFor(input))).status, 200);
        await stop(a);
        await expireLease(j.id);
        await b.rpc('reap');
        assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'COMPLETED');
        assert.equal(await db.aiProviderCall.count({ where: { requestId: j.id } }), 1);
        await assertAccounting(j.id, 5n, 1);
        a = await spawn();
      }
    );

    await t.test(
      'death after permit holds slot until deadline/grace, becomes unknown and never redispatches',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        await internal(input, 'claim', binding(input));
        await stop(a);
        await expireLease(j.id);
        await b.rpc('reap');
        assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'RUNNING');
        assert.equal(await db.aiExecutionSlot.count({ where: { requestId: j.id } }), 1);
        assert.equal(await b.rpc('claim'), null);
        await expireExecution(input);
        await b.rpc('reap');
        assert.equal(
          (await db.aiRequest.findUnique({ where: { id: j.id } })).status,
          'OUTCOME_UNKNOWN'
        );
        assert.equal(await db.aiExecutionSlot.count({ where: { requestId: j.id } }), 0);
        await assertAccounting(j.id, 0n, 0, 20n);
        assert.equal((await internal(input, 'claim', binding(input), b)).status, 409);
        assert.equal((await internal(input, 'receipt', receiptFor(input), b)).status, 200);
        const call = await db.aiProviderCall.findUnique({ where: { id: input.callId } });
        assert.equal(call.receiptPayload, null);
        assert.equal(call.state, 'RECEIVED');
        assert.equal(
          await db.aiMessage.count({ where: { requestId: j.id, role: 'ASSISTANT' } }),
          0
        );
        assert.equal(
          (await db.aiRequest.findUnique({ where: { id: j.id } })).status,
          'OUTCOME_UNKNOWN'
        );
        await assertAccounting(j.id, 5n, 0);
        a = await spawn();
      }
    );

    await t.test(
      'cancel before dispatch releases; cancel after dispatch preserves money and suppresses late text',
      async () => {
        const early = await fresh();
        const x = await plan(early);
        await results.cancel(early.id, early.principal, early.attemptId);
        assert.equal((await internal(x, 'claim', binding(x))).status, 409);
        await assertAccounting(early.id, 0n, 0);
        const j = await fresh();
        const input = await plan(j);
        await internal(input, 'claim', binding(input));
        await Promise.all([
          results.cancel(j.id, j.principal, j.attemptId),
          results.cancel(j.id, j.principal, j.attemptId),
        ]);
        await assertAccounting(j.id, 0n, 0, 20n);
        assert.equal(await db.aiExecutionSlot.count({ where: { requestId: j.id } }), 1);
        await internal(input, 'receipt', receiptFor(input));
        await results.finalize(j.id);
        assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'CANCELLED');
        assert.equal(
          (await db.aiProviderCall.findUnique({ where: { id: input.callId } })).receiptPayload,
          null
        );
        await assertAccounting(j.id, 5n, 0);
      }
    );

    await t.test(
      'session revoke and conversation delete suppress content but retain accounting',
      async () => {
        for (const deleted of [false, true]) {
          const j = await fresh();
          const input = await plan(j);
          await internal(input, 'claim', binding(input));
          const row = await db.aiRequest.findUnique({ where: { id: j.id } });
          if (deleted)
            await db.aiConversation.update({
              where: { id: row.conversationId },
              data: { deletedAt: new Date(), epoch: { increment: 1 } },
            });
          else
            await db.user.update({
              where: { id: j.user.id },
              data: { sessionVersion: { increment: 1 } },
            });
          await internal(input, 'receipt', receiptFor(input));
          await b.rpc('reap');
          assert.equal(
            (await db.aiRequest.findUnique({ where: { id: j.id } })).status,
            deleted ? 'DELETED' : 'REVOKED'
          );
          assert.equal(
            (await db.aiProviderCall.findUnique({ where: { id: input.callId } })).receiptPayload,
            null
          );
          assert.equal(
            await db.aiMessage.count({ where: { requestId: j.id, role: 'ASSISTANT' } }),
            0
          );
          await assertAccounting(j.id, 5n, 0);
        }
      }
    );

    await t.test(
      'internal authentication rejects user JWT, wrong operation, expired token and wrong call binding',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        const oldClaims = jwt.decode(auth.sign('CLAIM', input, new Date(Date.now() + 60000)));
        for (const token of [
          createAccessToken(j.user),
          auth.sign('RECEIPT', input, new Date(Date.now() + 60000)),
          jwt.sign(
            { ...oldClaims, iat: oldClaims.iat - 120, exp: oldClaims.iat - 60 },
            config.auth.secret,
            { algorithm: 'HS256', header: { kid: 'local-v1' } }
          ),
          auth.sign('CLAIM', { ...input, callId: randomUUID() }, new Date(Date.now() + 60000)),
        ]) {
          assert.equal((await internal(input, 'claim', binding(input), a, token)).status, 401);
        }
        const policy = await db.aiRuntimePolicy.findUnique({ where: { environment: 'be04' } });
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { dispatchEnabled: false },
        });
        assert.equal((await internal(input, 'claim', binding(input))).status, 503);
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { dispatchEnabled: policy.dispatchEnabled },
        });
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { limits: { ...limits, globalDayMicros: 0 } },
        });
        assert.equal(
          (await internal(input, 'claim', binding(input))).value.error.code,
          'AI_BUDGET_PAUSED'
        );
        await db.aiRuntimePolicy.update({ where: { environment: 'be04' }, data: { limits } });
        await results.cancel(j.id, j.principal, j.attemptId);
      }
    );

    await t.test(
      'claim waits for a concurrent kill switch and then refuses to dispatch',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        let claim;
        // Hold an uncommitted disable while the claim runs: it must wait, not read the old row.
        await db.$transaction(
          async (tx) => {
            await tx.$executeRaw`UPDATE ai_runtime_policies SET dispatch_enabled = false WHERE environment = 'be04'`;
            claim = internal(input, 'claim', binding(input));
            const early = await Promise.race([
              claim.then(() => 'finished'),
              new Promise((done) => setTimeout(() => done('waiting'), 750)),
            ]);
            assert.equal(early, 'waiting');
          },
          { timeout: 10000 }
        );
        assert.equal((await claim).status, 503);
        const call = await db.aiProviderCall.findUnique({ where: { id: input.callId } });
        assert.equal(call.state, 'PLANNED');
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { dispatchEnabled: true },
        });
        await results.cancel(j.id, j.principal, j.attemptId);
      }
    );

    await t.test(
      'OPS-02 kill switch while queued: no permit, no model call, the unit is refunded',
      async () => {
        // Dispatch off: the worker claims the job, planning refuses, the request fails cleanly.
        const j = await fresh();
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { dispatchEnabled: false },
        });
        assert.equal(await a.rpc('tick'), true);
        const row = await db.aiRequest.findUnique({ where: { id: j.id } });
        assert.deepEqual([row.status, row.errorCode], ['FAILED', 'AI_RESULT_UNAVAILABLE']);
        assert.equal(
          await db.aiProviderCall.count({
            where: { requestId: j.id, dispatchedAt: { not: null } },
          }),
          0
        );
        assert.equal(await db.aiExecutionSlot.count({ where: { requestId: j.id } }), 0);
        await assertAccounting(j.id, 0n, 0);
        // Admission off as well: a queued request is revoked by the sweeper and refunded.
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { dispatchEnabled: true },
        });
        const k = await fresh();
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { admissionEnabled: false, dispatchEnabled: false },
        });
        await b.rpc('reap');
        assert.equal((await db.aiRequest.findUnique({ where: { id: k.id } })).status, 'REVOKED');
        assert.equal(await db.aiProviderCall.count({ where: { requestId: k.id } }), 0);
        await assertAccounting(k.id, 0n, 0);
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { admissionEnabled: true, dispatchEnabled: true },
        });
      }
    );

    let ops02Completed;
    await t.test(
      'OPS-02 kill switch while a call runs: the receipt is still recorded and charged once',
      async () => {
        // Dispatch off after the permit: the authorized call finishes and is delivered.
        const j = await fresh();
        const input = await plan(j);
        assert.equal((await internal(input, 'claim', binding(input))).status, 200);
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { dispatchEnabled: false },
        });
        assert.equal((await internal(input, 'receipt', receiptFor(input))).status, 200);
        await results.finalize(j.id);
        assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'COMPLETED');
        assert.equal(
          await db.aiMessage.count({ where: { requestId: j.id, role: 'ASSISTANT' } }),
          1
        );
        await assertAccounting(j.id, 5n, 1);
        // The repeat receipt is idempotent: the cost is not charged twice.
        assert.equal((await internal(input, 'receipt', receiptFor(input))).status, 200);
        await assertAccounting(j.id, 5n, 1);
        ops02Completed = j;
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { dispatchEnabled: true },
        });
        // Full kill switch after the permit: the switch stops new questions and new calls;
        // the call already authorized and paid for still finishes, is charged once and the
        // sweeper does not undo it.
        const k = await fresh();
        const second = await plan(k);
        assert.equal((await internal(second, 'claim', binding(second))).status, 200);
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { admissionEnabled: false, dispatchEnabled: false },
        });
        assert.equal((await internal(second, 'receipt', receiptFor(second))).status, 200);
        await b.rpc('reap');
        assert.equal((await db.aiRequest.findUnique({ where: { id: k.id } })).status, 'COMPLETED');
        assert.equal(
          await db.aiMessage.count({ where: { requestId: k.id, role: 'ASSISTANT' } }),
          1
        );
        await assertAccounting(k.id, 5n, 1);
        // No new question is accepted while the switch is off.
        await assert.rejects(
          api.create(k.principal, k.attemptId, { ...k.body, clientRequestId: randomUUID() }),
          { code: 'AI_NOT_ELIGIBLE' }
        );
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { admissionEnabled: true, dispatchEnabled: true },
        });
      }
    );

    await t.test('OPS-02 operators trace a request by id without reading its content', async () => {
      const { traceRequest, outcomeLine } = require('./observability');
      const j = ops02Completed;
      assert.ok(j, 'previous OPS-02 test must have completed a request');
      const trace = await traceRequest(db, j.id);
      assert.equal(trace.status, 'COMPLETED');
      assert.equal(trace.calls.length, 1);
      assert.deepEqual(
        [trace.calls[0].state, trace.calls[0].usageStatus, trace.calls[0].costMicros],
        ['RECEIVED', 'FINAL', '5']
      );
      assert.equal(trace.calls[0].providerRequestId, 'synthetic-provider-id');
      assert.deepEqual(trace.calls[0].tokens, { input: 2, output: 3, reasoning: 0 });
      assert.equal(trace.labId, lab.id);
      assert.equal(trace.role, 'STUDENT');
      assert.deepEqual(
        trace.reservations.map((r) => r.scope),
        ['GLOBAL_DAY', 'GLOBAL_MONTH', 'USER_DAY']
      );
      const types = trace.events.map((e) => e.type);
      for (const type of ['AI_REQUEST_QUEUED', 'AI_PROVIDER_DISPATCHED', 'AI_RECEIPT_RECORDED'])
        assert.ok(types.includes(type), type);
      const text = JSON.stringify(trace) + JSON.stringify(outcomeLine(trace));
      for (const secret of [
        j.body.message,
        'Synthetic answer',
        'Check the lab',
        j.user.email,
        j.attemptId,
      ])
        assert.equal(text.includes(secret), false, 'trace must not contain content or ids');
      assert.equal(
        /"userId"|"attemptId"|"conversationId"|"snapshot"|"analyzeInput"/.test(text),
        false
      );
      await assert.rejects(traceRequest(db, randomUUID()), { code: 'AI_RESOURCE_NOT_FOUND' });
      // The worker writes the same line for every request it handles.
      const k = await fresh();
      const lines = [];
      const { createWorker } = require('../workers/aiWorker');
      await createWorker(db, config, {
        workerId: 'ops02_logger',
        prepare: fakePrepare,
        analyze: async () => {
          throw Object.assign(new Error('AI_PROVIDER_UNAVAILABLE'), {
            code: 'AI_PROVIDER_UNAVAILABLE',
          });
        },
        log: (line) => lines.push(line),
      }).tick();
      const outcome = lines.find((l) => l.event === 'ai.request.outcome');
      assert.equal(outcome.requestId, k.id);
      assert.equal(outcome.workerId, 'ops02_logger');
      assert.ok(
        lines.some((l) => l.event === 'ai.worker.error' && l.code === 'AI_PROVIDER_UNAVAILABLE')
      );
      assert.equal(JSON.stringify(lines).includes(k.body.message), false);
      const after = await db.aiRequest.findUnique({ where: { id: k.id } });
      if (['QUEUED', 'RUNNING'].includes(after.status))
        await results.cancel(k.id, k.principal, k.attemptId);
    });

    await t.test(
      'OPS-02 cost by model and group matches the ledger; budget alerts fire once',
      async () => {
        const { costReport, alertMonitor } = require('./observability');
        const report = await costReport(db, { environment: 'be04', days: 1 });
        const dispatched = await db.aiProviderCall.aggregate({
          where: {
            dispatchedAt: { not: null },
            request: {
              reservations: { some: { bucket: { scopeType: 'GLOBAL_DAY', scopeKey: 'be04' } } },
            },
          },
          _sum: { costMicros: true },
          _count: { _all: true },
        });
        assert.equal(report.total.costMicros, String(dispatched._sum.costMicros ?? 0n));
        assert.equal(report.total.calls, dispatched._count._all);
        const sum = (rows) => rows.reduce((acc, r) => acc + BigInt(r.costMicros), 0n);
        assert.equal(String(sum(report.byModel)), report.total.costMicros);
        assert.equal(String(sum(report.byGroup)), report.total.costMicros);
        assert.ok(report.byGroup.some((r) => r.role === 'STUDENT' && r.labId === lab.id));
        assert.ok(BigInt(report.total.costMicros) >= 10n);
        const day = await db.aiQuotaBucket.findFirst({
          where: {
            scopeType: 'GLOBAL_DAY',
            scopeKey: 'be04',
            windowStart: { lte: new Date() },
            windowEnd: { gt: new Date() },
          },
        });
        assert.equal(report.budget.day.spentMicros, String(day.spentMicros));
        assert.equal(report.budget.admissionEnabled, true);
        assert.equal(JSON.stringify(report).includes('@example.invalid'), false);
        // Lower the policy ceiling to what is already committed: the 100% alert fires once.
        const policy = await db.aiRuntimePolicy.findUnique({ where: { environment: 'be04' } });
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: {
            limits: {
              ...policy.limits,
              globalDayMicros: Number(report.budget.day.committedMicros),
            },
          },
        });
        try {
          const lines = [];
          const monitor = alertMonitor(
            db,
            { environment: 'be04', redactionValues: [process.env.AI_SERVICE_SECRET] },
            { env: {}, log: (line) => lines.push(line) }
          );
          const first = await monitor.check();
          assert.ok(
            first.some((a) => a.code === 'AI_BUDGET_DAY_100'),
            JSON.stringify(first)
          );
          // Same window: the same condition is not sent again.
          assert.equal(
            (await monitor.check()).some((a) => a.code === 'AI_BUDGET_DAY_100'),
            false
          );
          assert.ok(lines.some((l) => l.event === 'ai.alert' && l.code === 'AI_BUDGET_DAY_100'));
          assert.equal(JSON.stringify(lines).includes(process.env.AI_SERVICE_SECRET), false);
        } finally {
          await db.aiRuntimePolicy.update({
            where: { environment: 'be04' },
            data: { limits: policy.limits },
          });
        }
      }
    );

    await t.test(
      'queue expiry, live heartbeat, current cohort and shared capacity are enforced',
      async () => {
        const expired = await fresh();
        await db.aiRequest.update({
          where: { id: expired.id },
          data: { createdAt: new Date(Date.now() - 11000) },
        });
        await b.rpc('reap');
        assert.equal(
          (await db.aiRequest.findUnique({ where: { id: expired.id } })).status,
          'EXPIRED'
        );
        await assertAccounting(expired.id, 0n, 0);
        const j = await fresh();
        const x = await plan(j);
        await a.rpc('heartbeat', j.id, x.leaseVersion);
        assert.ok(
          (await db.aiRequest.findUnique({ where: { id: j.id } })).leaseExpiresAt >
            new Date(Date.now() + 10000)
        );
        const policy = await db.aiRuntimePolicy.findUnique({ where: { environment: 'be04' } });
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: {
            eligibilityRules: {
              ...policy.eligibilityRules,
              userIds: policy.eligibilityRules.userIds.filter((id) => id !== j.user.id),
            },
          },
        });
        assert.equal((await internal(x, 'claim', binding(x))).status, 503);
        await b.rpc('reap');
        await assertAccounting(j.id, 0n, 0);
        const one = await fresh();
        const i1 = await plan(one);
        await internal(i1, 'claim', binding(i1));
        const two = await fresh();
        const i2 = await plan(two);
        await internal(i2, 'claim', binding(i2));
        await internal(i1, 'receipt', receiptFor(i1));
        await results.finalize(one.id);
        // Capacity is taken while planning, so a full environment refuses the plan itself.
        const three = await fresh();
        await db.aiRuntimePolicy.update({
          where: { environment: 'be04' },
          data: { limits: { ...limits, globalConcurrency: 1 } },
        });
        await assert.rejects(plan(three), { code: 'AI_CAPACITY_EXHAUSTED' });
        await internal(i2, 'receipt', receiptFor(i2));
        await results.finalize(two.id);
        const i3 = await a.rpc('plan', three.id);
        assert.equal((await internal(i3, 'claim', binding(i3))).status, 200);
        await internal(i3, 'receipt', receiptFor(i3));
        await results.finalize(three.id);
      }
    );

    await t.test(
      'OPS-04 a second worker that finds every slot busy puts the question back in the queue',
      async () => {
        // fresh() rewrites the policy, so both questions are asked before capacity drops to 1.
        const held = await fresh();
        const waiting = await fresh();
        try {
          // Worker A holds the only provider slot.
          const inputHeld = await plan(held);
          await internal(inputHeld, 'claim', binding(inputHeld));
          await db.aiRuntimePolicy.update({
            where: { environment: 'be04' },
            data: { limits: { ...limits, globalConcurrency: 1 } },
          });
          // Worker B takes the next question while the slot is busy: nothing is dispatched
          // and the learner's question waits instead of failing.
          assert.equal(await b.rpc('tick'), true);
          const back = await db.aiRequest.findUnique({ where: { id: waiting.id } });
          assert.equal(back.status, 'QUEUED');
          assert.equal(back.leaseOwner, null);
          assert.ok(back.startedAt, 'a requeued question stays claimable until its deadline');
          assert.equal(await db.aiExecutionSlot.count({ where: { requestId: waiting.id } }), 0);
          assert.equal(
            await db.aiProviderCall.count({
              where: { requestId: waiting.id, dispatchedAt: { not: null } },
            }),
            0
          );
          // Once A's answer is recorded the slot is free and the same question is answered.
          await internal(inputHeld, 'receipt', receiptFor(inputHeld));
          await results.finalize(held.id);
          assert.equal(await a.rpc('tick'), true);
          assert.equal(
            (await db.aiRequest.findUnique({ where: { id: waiting.id } })).status,
            'COMPLETED'
          );
        } finally {
          await db.aiRuntimePolicy.update({ where: { environment: 'be04' }, data: { limits } });
        }
      }
    );

    await t.test(
      'invalid output still costs money; incomplete usage remains reserved without fabricated zeroes',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        await internal(input, 'claim', binding(input));
        const invalid = receiptFor(input);
        invalid.output.evidenceIds = ['fabricated_evidence'];
        await internal(input, 'receipt', invalid);
        await results.finalize(j.id);
        assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'FAILED');
        await assertAccounting(j.id, 5n, 0);
        const rejected = await db.aiEventOutbox.findFirst({
          where: { type: 'AI_OUTPUT_REJECTED', payload: { path: ['requestId'], equals: j.id } },
        });
        assert.deepEqual(rejected.payload, {
          requestId: j.id,
          callId: input.callId,
          reason: 'AI_INVALID_OUTPUT',
        });
        const unknown = await fresh();
        const x = await plan(unknown);
        await internal(x, 'claim', binding(x));
        await internal(
          x,
          'receipt',
          receiptFor(x, {
            outcome: 'KNOWN_FAILURE',
            output: null,
            usage: {
              status: 'UNRESOLVED',
              inputTokens: null,
              outputTokens: null,
              reasoningTokens: null,
            },
          })
        );
        await results.finalize(unknown.id);
        const call = await db.aiProviderCall.findUnique({ where: { id: x.callId } });
        assert.equal(call.costMicros, null);
        assert.equal(call.inputTokens, null);
        await assertAccounting(unknown.id, 0n, 0, 20n);
        await results.reconcile(unknown.id, 'known_usage', {
          status: 'FINAL',
          inputTokens: 2,
          outputTokens: 3,
          reasoningTokens: 0,
        });
        await assertAccounting(unknown.id, 5n, 0);
      }
    );

    await t.test(
      'a valid reply with unresolved retry costs publishes once and holds the original money reservation',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        await internal(input, 'claim', binding(input));
        await internal(
          input,
          'receipt',
          receiptFor(input, {
            usage: {
              status: 'UNRESOLVED',
              inputTokens: null,
              outputTokens: null,
              reasoningTokens: null,
            },
          })
        );
        await results.finalize(j.id);
        const resource = (await api.read(j.principal, j.attemptId, 'id', j.id)).data;
        assert.equal(resource.status, 'COMPLETED');
        assert.equal(resource.responseMode, 'LLM');
        assert.equal(resource.result.answer.summary, 'Synthetic answer');
        await assertAccounting(j.id, 0n, 1, 20n);
        assert.equal(await db.aiExecutionSlot.count({ where: { requestId: j.id } }), 0);
        assert.equal(await results.finalize(j.id), false);
        assert.equal(
          await db.aiMessage.count({ where: { requestId: j.id, role: 'ASSISTANT' } }),
          1
        );
      }
    );

    await t.test('rejected answers retain only an allowlisted diagnostic code', async () => {
      const j = await fresh();
      const input = await plan(j);
      await internal(input, 'claim', binding(input));
      const invalid = receiptFor(input);
      invalid.output.summary = 'password=private-test-canary';
      await internal(input, 'receipt', invalid);
      await results.finalize(j.id);
      const rejected = await db.aiEventOutbox.findFirst({
        where: { type: 'AI_OUTPUT_REJECTED', payload: { path: ['requestId'], equals: j.id } },
      });
      assert.deepEqual(rejected.payload, {
        requestId: j.id,
        callId: input.callId,
        reason: 'AI_UNSAFE_OUTPUT',
      });
      const call = await db.aiProviderCall.findUnique({ where: { id: input.callId } });
      assert.equal(call.receiptPayload, null);
      assert.equal(call.analyzeInput, null);
      assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'FAILED');
      await assertAccounting(j.id, 5n, 0);
    });

    await t.test(
      'late usage receipt works after request identity and content have been purged',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        await internal(input, 'claim', binding(input));
        await results.cancel(j.id, j.principal, j.attemptId);
        const row = await db.aiRequest.findUnique({ where: { id: j.id } });
        await db.aiMessage.deleteMany({ where: { requestId: j.id } });
        await db.$executeRaw`UPDATE ai_provider_calls SET analyze_input = NULL WHERE id = ${input.callId}::uuid`;
        await db.$executeRaw`UPDATE ai_requests SET user_id=NULL, attempt_id=NULL, conversation_id=NULL, snapshot=NULL, purged_at=clock_timestamp() WHERE id=${j.id}::uuid`;
        await db.aiConversation.update({
          where: { id: row.conversationId },
          data: { deletedAt: new Date(), userId: null, attemptId: null },
        });
        assert.equal((await internal(input, 'receipt', receiptFor(input))).status, 200);
        await assertAccounting(j.id, 5n, 0);
        assert.equal(
          (await db.aiProviderCall.findUnique({ where: { id: input.callId } })).receiptPayload,
          null
        );
        assert.equal(await db.aiMessage.count({ where: { requestId: j.id } }), 0);
      }
    );

    await t.test(
      'finalization DB failure rolls message, quota, request and outbox back together',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        await internal(input, 'claim', binding(input));
        await db.$executeRawUnsafe(
          "CREATE FUNCTION be04_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='AI_REQUEST_COMPLETED' THEN RAISE EXCEPTION 'synthetic fault'; END IF; RETURN NEW; END $$"
        );
        await db.$executeRawUnsafe(
          'CREATE TRIGGER be04_fault BEFORE INSERT ON ai_event_outbox FOR EACH ROW EXECUTE FUNCTION be04_fault()'
        );
        try {
          // The receipt still commits; only the finishing step rolls back to its savepoint.
          assert.equal((await internal(input, 'receipt', receiptFor(input))).status, 200);
          const call = await db.aiProviderCall.findUnique({ where: { id: input.callId } });
          assert.ok(call.receiptHash);
          await assert.rejects(results.finalize(j.id));
          assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'RUNNING');
          assert.equal(
            await db.aiMessage.count({ where: { requestId: j.id, role: 'ASSISTANT' } }),
            0
          );
          const r = await db.aiReservation.findFirst({ where: { requestId: j.id } });
          assert.equal(r.status, 'RESERVED');
          assert.equal(r.unitUsed, null);
        } finally {
          await db.$executeRawUnsafe('DROP TRIGGER be04_fault ON ai_event_outbox');
          await db.$executeRawUnsafe('DROP FUNCTION be04_fault()');
        }
        await results.finalize(j.id);
        await assertAccounting(j.id, 5n, 1);
      }
    );

    await t.test(
      'slow fake generation holds no attempt lock; real CLI runs before generation finishes',
      async () => {
        const j = await fresh();
        let done = false;
        const tick = a.rpc('tick', 6000).then(() => {
          done = true;
        });
        for (let i = 0; i < 200; i++) {
          const call = await db.aiProviderCall.findFirst({
            where: { requestId: j.id, state: 'DISPATCHED' },
          });
          if (call) break;
          if (i === 199 || done)
            assert.fail(
              `Worker did not dispatch: ${JSON.stringify(await db.aiRequest.findUnique({ where: { id: j.id }, select: { status: true, errorCode: true } }))}`
            );
          await delay(20);
        }
        const command = await fetch(`${b.base}/api/lab-attempts/${j.attemptId}/commands`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${createAccessToken(j.user)}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ command: 'enable', deviceId: 'R1', expectedRevision: 0 }),
        });
        assert.equal(command.status, 200, JSON.stringify(await command.json()));
        assert.equal(done, false, 'CLI was blocked until model completion');
        await tick;
        const finished = await db.aiRequest.findUnique({ where: { id: j.id } });
        assert.ok(
          +finished.heartbeatAt - +finished.startedAt >= 4500,
          'Worker heartbeats during generation'
        );
        const response = await api.read(j.principal, j.attemptId, 'id', j.id);
        parseRequestResource(response.data);
        assert.equal(response.data.status, 'COMPLETED');
        assert.equal(response.data.stale, true);
        assert.equal(response.data.sourceRevision, 0);
        assert.equal(response.data.currentRevision, 1);
      }
    );

    for (const finalizer of ['worker', 'sweeper']) {
      await t.test(
        `durable Gemini 503 receipt ends at once (${finalizer} is a no-op) without refunding unknown cost`,
        async () => {
          const j = await fresh();
          const input = await plan(j);
          await internal(input, 'claim', binding(input));
          const failure = receiptFor(input, {
            outcome: 'OUTCOME_UNKNOWN',
            finishReason: 'GEMINI_HTTP_503',
            output: null,
            usage: {
              status: 'UNRESOLVED',
              inputTokens: null,
              outputTokens: null,
              reasoningTokens: null,
            },
          });
          assert.equal((await internal(input, 'receipt', failure)).status, 200);
          const running = await db.aiRequest.findUnique({ where: { id: j.id } });
          assert.equal(running.status, 'OUTCOME_UNKNOWN');
          assert.ok(+running.deadlineAt - Date.now() > 40000);
          if (finalizer === 'worker') assert.equal(await results.finalize(j.id), false);
          else await a.rpc('reap');
          const resource = (await api.read(j.principal, j.attemptId, 'id', j.id)).data;
          assert.equal(resource.status, 'OUTCOME_UNKNOWN');
          assert.equal(resource.result, null);
          assert.equal(resource.quota.remaining, limits.userDay);
          assert.equal(
            await db.aiMessage.count({ where: { requestId: j.id, role: 'ASSISTANT' } }),
            0
          );
          const reservations = await db.aiReservation.findMany({ where: { requestId: j.id } });
          assert.ok(
            reservations.every(
              (r) => r.status === 'UNRESOLVED' && r.unitUsed === 0 && r.settledCostMicros === null
            )
          );
          assert.equal(await db.aiExecutionSlot.count({ where: { requestId: j.id } }), 1);
          await db.aiRuntimePolicy.update({
            where: { environment: 'be04' },
            data: { limits: { ...limits, globalConcurrency: 1 } },
          });
          try {
            await assert.rejects(fresh(api, 'be04', { ...limits, globalConcurrency: 1 }), {
              code: 'AI_CAPACITY_EXHAUSTED',
            });
          } finally {
            await db.aiRuntimePolicy.update({ where: { environment: 'be04' }, data: { limits } });
          }
          assert.equal((await internal(input, 'receipt', failure)).status, 200);
          assert.equal(await results.finalize(j.id), false);
          assert.equal(await b.rpc('claim'), null);
          await expireExecution(input);
          await a.rpc('reap');
          assert.equal(await db.aiExecutionSlot.count({ where: { requestId: j.id } }), 0);
        }
      );
    }

    await t.test(
      'unknown usage refunds unit, books original reservation after 24h, and adjusts final cost once',
      async () => {
        const j = await fresh();
        const input = await plan(j);
        await internal(input, 'claim', binding(input));
        await results.cancel(j.id, j.principal, j.attemptId);
        await db.aiProviderCall.update({
          where: { id: input.callId },
          data: { dispatchedAt: new Date(Date.now() - 25 * 3600000) },
        });
        await results.estimate(j.id);
        await results.estimate(j.id);
        await assertAccounting(j.id, 20n, 0);
        const usage = { status: 'FINAL', inputTokens: 2, outputTokens: 3, reasoningTokens: 0 };
        await Promise.all([
          results.reconcile(j.id, 'invoice_1', usage),
          results.reconcile(j.id, 'invoice_1', usage),
        ]);
        await assertAccounting(j.id, 5n, 0);
        assert.equal(
          await db.aiUsageAdjustment.count({
            where: { providerCallId: input.callId, reason: { startsWith: 'FINAL:' } },
          }),
          1
        );
        const reservation = await db.aiReservation.findFirst({ where: { requestId: j.id } });
        assert.equal(reservation.settledCostMicros, 20n);
        assert.equal((await db.aiRequest.findUnique({ where: { id: j.id } })).status, 'CANCELLED');
      }
    );
    await t.test(
      'production caps each student at 20 per day while local exceeds old quota and budgets',
      async () => {
        const { leases } = require('./leases');
        async function complete(j, runtime) {
          const workerId = 'quota_worker';
          const row = await leases(db, runtime).claim(workerId);
          assert.equal(row.id, j.id);
          const permits = dispatch(db, runtime);
          const input = await permits.plan(j.id, workerId, row.leaseVersion, fakePrepare(row));
          await permits.claim(binding(input));
          const output = receipts(db, runtime);
          await output.record(receiptFor(input));
          await output.finalize(j.id, { workerId, leaseVersion: row.leaseVersion });
          const saved = await service(db, runtime).read(j.principal, j.attemptId, 'id', j.id);
          assert.equal(saved.data.status, 'COMPLETED');
          assert.equal(saved.data.result.answer.summary, 'Synthetic answer');
        }
        for (const environment of ['production', 'admin-test']) {
          // Even a stray unlimited flag cannot disable production limits.
          const runtime = { ...config, environment, unlimitedUsage: true };
          const usageLimits = { ...limits, userDay: 20 };
          const policyData = {
            admissionEnabled: true,
            dispatchEnabled: true,
            providerConfigId: 'synthetic-paid',
            eligibilityRules: { userIds: [], labIds: [lab.id] },
            limits: usageLimits,
          };
          // Other integration files share this database and may already own the row.
          await db.aiRuntimePolicy.upsert({
            where: { environment },
            create: { environment, ...policyData },
            update: policyData,
          });
          const requestApi = service(db, runtime);
          const j = await fresh(requestApi, environment, usageLimits);
          if (environment === 'production') {
            const bucket = await db.aiReservation.findFirst({
              where: { requestId: j.id, bucket: { scopeType: 'USER_DAY' } },
            });
            await db.aiQuotaBucket.update({
              where: { id: bucket.bucketId },
              data: { usedUnits: 19 },
            });
            await complete(j, runtime);
            const quota = (await requestApi.info(j.principal, j.attemptId, true)).data.quota;
            assert.equal(quota.remaining, 0);
            assert.equal(quota.unlimited, undefined);
            const row = await db.aiRequest.findUnique({ where: { id: j.id } });
            const tomorrow = await require('./quota').userQuota(
              db,
              environment,
              row.ownerKey,
              { limits: usageLimits },
              new Date(Date.now() + 86400000),
              runtime
            );
            assert.equal(tomorrow.remaining, 20);
            await assert.rejects(
              requestApi.create(j.principal, j.attemptId, {
                ...j.body,
                clientRequestId: randomUUID(),
              }),
              { code: 'AI_QUOTA_EXHAUSTED' }
            );
            const another = await fresh(requestApi, environment, usageLimits);
            assert.equal(
              (await requestApi.info(another.principal, another.attemptId, true)).data.quota
                .remaining,
              19
            );
            await receipts(db, runtime).cancel(another.id);
          } else {
            const reservations = await db.aiReservation.findMany({ where: { requestId: j.id } });
            for (const reservation of reservations) {
              const bucket = await db.aiQuotaBucket.findUnique({
                where: { id: reservation.bucketId },
              });
              await db.aiQuotaBucket.update({
                where: { id: bucket.id },
                data: {
                  usedUnits: bucket.scopeType === 'USER_DAY' ? 19 : 0,
                  spentMicros: 99980n,
                  limitUnits: bucket.scopeType === 'USER_DAY' ? 20 : 0,
                  limitMicros: 100000n,
                },
              });
            }
            await complete(j, runtime);
            for (let i = 0; i < 27; i++) {
              const response = await requestApi.create(j.principal, j.attemptId, {
                ...j.body,
                clientRequestId: randomUUID(),
              });
              assert.equal(response.data.quota.unlimited, true);
              await complete({ ...j, id: response.data.requestId }, runtime);
            }
            const quota = (await requestApi.info(j.principal, j.attemptId, true)).data.quota;
            assert.deepEqual(quota, {
              unlimited: true,
              remaining: null,
              reserved: 0,
              resetAt: null,
            });
            const buckets = await db.aiQuotaBucket.findMany({
              where: { id: { in: reservations.map((r) => r.bucketId) } },
            });
            assert.ok(
              buckets.every(
                (b) => b.reservedUnits === 0 && b.reservedMicros === 0n && b.spentMicros === 100120n
              )
            );
            assert.equal(buckets.find((b) => b.scopeType === 'USER_DAY').usedUnits, 47);
          }
        }
      }
    );
  } finally {
    await Promise.all(peers.map(stop));
    await disconnectDatabase();
  }
});
