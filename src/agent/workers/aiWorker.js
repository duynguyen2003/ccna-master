const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { schemas } = require('@ccna/shared/aiLabContract');
const { leases } = require('../node/leases');
const { dispatch } = require('../node/dispatch');
const { receipts } = require('../node/receipts');
const { serviceAuth } = require('../node/serviceAuth');
const { contextPreparer } = require('../node/context');
const { pythonAnalyze } = require('../node/pythonTransport');
const { setProgress } = require('../node/progress');
const { runSweeper } = require('./aiSweeper');
const { traceRequest, outcomeLine, safeCode } = require('../node/observability');

function isDatabaseTimeout(error) {
  return (
    ['P1001', 'P1002', 'P1017', 'P2024', 'ETIMEDOUT', 'ECONNRESET'].includes(error.code) ||
    /query read timeout|connection terminated unexpectedly|expired transaction|timeout exceeded when trying to connect/i.test(
      error.message || ''
    )
  );
}

function createWorker(prisma, config, adapters, { reapBeforeClaim = true } = {}) {
  const workerId = adapters.workerId || `worker_${randomUUID()}`;
  const queue = leases(prisma, config);
  const permits = dispatch(prisma, config);
  const results = receipts(prisma, config);
  const auth = serviceAuth(config.auth || {});
  const prepare = adapters.prepare || contextPreparer(prisma, config);
  // OPS-02: one structured line per request, keyed by requestId/callId, no content.
  const log =
    adapters.log === undefined ? (line) => console.info(JSON.stringify(line)) : adapters.log;
  return {
    workerId,
    async tick() {
      if (reapBeforeClaim) await queue.reap();
      const row = await queue.claim(workerId);
      if (!row) return false;
      const started = Date.now();
      const timed = (phase, from) => {
        if (config.timingsEnabled)
          console.info(
            JSON.stringify({
              event: 'ai.worker.timing',
              requestId: row.id,
              phase,
              ms: Math.max(0, Date.now() - from),
            })
          );
      };
      timed('queue', +new Date(row.createdAt));
      let heartbeat = Promise.resolve();
      let leaseLost = false;
      let planned = false;
      let requeued = false;
      const timer = setInterval(() => {
        heartbeat = heartbeat
          .then(() => queue.heartbeat(row.id, workerId, row.leaseVersion))
          .catch(() => {
            leaseLost = true;
          });
      }, 5000);
      try {
        // Diagnostics/context building, HTTP, sleeps and provider execution are
        // deliberately OUTSIDE all transactions. The BE-05 projector/history
        // reader is the default; execution uses the Python Gemini service.
        const prepared = await prepare(row);
        timed('context', started);
        const input = await permits.plan(row.id, workerId, row.leaseVersion, prepared);
        planned = true;
        await setProgress(prisma, row, workerId, 'ANALYZING');
        const analyzing = Date.now();
        const ack = schemas.InternalAnalyzeResponse.parse(
          await adapters.analyze(input, {
            analyzeToken: auth.sign('ANALYZE', input, input.deadlineAt),
            claimToken: auth.sign('CLAIM', input, input.deadlineAt),
            receiptToken: auth.sign('RECEIPT', input, new Date(+new Date(input.deadlineAt) + 5000)),
          })
        );
        if (ack.callId !== input.callId || ack.contextHash !== input.contextHash || leaseLost)
          throw new Error('AI_LEASE_LOST');
        timed('analyze_roundtrip', analyzing);
        const call = await prisma.aiProviderCall.findUnique({ where: { id: input.callId } });
        if (call?.receiptHash !== ack.receiptHash) throw new Error('AI_RECEIPT_MISSING');
        // Recording the receipt normally finishes the request; finalize only if it did not.
        const current = await prisma.aiRequest.findUnique({
          where: { id: row.id },
          select: { status: true },
        });
        if (['QUEUED', 'RUNNING'].includes(current?.status)) {
          await setProgress(prisma, row, workerId, 'FINALIZING');
          await results.finalize(row.id, { workerId, leaseVersion: row.leaseVersion });
        }
        timed('validated_result', started);
      } catch (error) {
        adapters.onError?.(error);
        log?.({ event: 'ai.worker.error', requestId: row.id, workerId, code: safeCode(error) });
        // If a permit was claimed, only receipt/reaper can determine outcome.
        // Never repeat analyze/generation on a transport error.
        try {
          // Every provider slot was busy at planning, so nothing was dispatched: wait in the
          // queue for a slot rather than fail (OPS-04, two workers with one slot).
          requeued =
            error.code === 'AI_CAPACITY_EXHAUSTED' && !planned
              ? await queue.requeueBeforeDispatch(row.id, workerId, row.leaseVersion)
              : false;
          if (!requeued) await queue.failBeforeDispatch(row.id, workerId, row.leaseVersion);
        } catch (error) {
          if (error.code !== 'AI_LEASE_LOST') throw error;
        }
      } finally {
        clearInterval(timer);
        await heartbeat;
      }
      // A requeued question has no outcome yet; the worker that answers it logs one.
      if (log && !requeued)
        try {
          const trace = await traceRequest(prisma, row.id);
          log(outcomeLine(trace, { workerId, tickMs: Date.now() - started }));
        } catch {
          /* Logging never changes the outcome of a tick. */
        }
      return true;
    },
  };
}

async function main() {
  require('../../backend/src/config/env');
  const { runtimeConfig } = require('../node/workerConfig');
  const { getPrisma, disconnectDatabase } = require('../../backend/src/config/database');
  const config = runtimeConfig();
  if (!config.enabled)
    throw new Error(
      'Worker disabled: configure a supported Gemini environment and explicit activation'
    );
  let stopping = false;
  const sweepAbort = new AbortController();
  process.on('SIGINT', () => {
    stopping = true;
    sweepAbort.abort();
  });
  process.on('SIGTERM', () => {
    stopping = true;
    sweepAbort.abort();
  });
  const inlineSweeper = process.env.AI_INLINE_SWEEPER === 'true';
  const worker = createWorker(
    getPrisma(),
    config,
    { analyze: workerAnalyze(process.env) },
    { reapBeforeClaim: !inlineSweeper }
  );
  const sweeping = inlineSweeper
    ? runSweeper(getPrisma(), config, {
        signal: sweepAbort.signal,
        onError: () => console.error('AI_SWEEPER_FAILED'),
        onExportError: () => console.error('AI_ANALYTICS_EXPORT_FAILED'),
        onAlertError: () => console.error('AI_ALERT_CHECK_FAILED'),
        onRetentionError: (_error, step) => console.error(`AI_RETENTION_FAILED ${step}`),
      })
    : Promise.resolve();
  if (inlineSweeper) console.info(JSON.stringify({ event: 'ai.sweeper.started', mode: 'inline' }));
  try {
    while (!stopping) {
      try {
        await worker.tick();
      } catch (error) {
        if (!isDatabaseTimeout(error)) throw error;
        console.warn('AI_WORKER_DATABASE_RETRY');
      }
      await delay(1000);
    }
  } finally {
    sweepAbort.abort();
    await sweeping;
    await disconnectDatabase();
  }
}
function workerAnalyze(env, adapters = { pythonAnalyze }) {
  if (!['python-gemini', 'app-gemini', 'production-gemini'].includes(env.AI_WORKER_MODE))
    throw new Error('AI_DISABLED');
  return adapters.pythonAnalyze(
    env.AI_ANALYZE_URL || 'http://127.0.0.1:8001/internal/v1/lab-assistant/analyze'
  );
}
if (require.main === module)
  main().catch(() => {
    console.error('AI worker stopped; check server-only worker configuration/database');
    process.exitCode = 1;
  });
module.exports = { createWorker, workerAnalyze, isDatabaseTimeout };
