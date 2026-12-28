const { setTimeout: delay } = require('node:timers/promises');
const { leases } = require('../node/leases');
const { analyticsExporter } = require('../node/analytics');
const { alertMonitor } = require('../node/observability');
const { retentionService } = require('../node/retention');

// Runs without a provider key or a generation worker. Never dispatches model calls.
// Also exports outbox events to the pseudonymous analytics table (BE-07) and,
// about once a minute, checks budget/provider/queue signals and sends alerts (OPS-02)
// and runs one retention pass: deleted accounts, expired chat and details (BE-08).
async function runSweeper(
  prisma,
  config,
  {
    signal,
    intervalMs = 2000,
    alertIntervalMs = 60000,
    retentionIntervalMs = 60000,
    alerts = alertMonitor(prisma, config),
    retention = retentionService(prisma, config),
    onError = () => {},
    onExportError = onError,
    onAlertError = onError,
    onRetentionError = onError,
  } = {}
) {
  const queue = leases(prisma, config);
  const exporter = analyticsExporter(prisma, {
    environment: config.environment,
    ownerSecret: config.ownerSecret ?? process.env.AI_OWNER_SECRET,
  });
  let alertedAt = 0;
  let retainedAt = 0;
  while (!signal?.aborted) {
    try {
      await queue.reap();
    } catch (error) {
      onError(error);
    }
    try {
      await exporter.run();
    } catch (error) {
      onExportError(error);
    }
    if (alerts && Date.now() - alertedAt >= alertIntervalMs) {
      alertedAt = Date.now();
      try {
        await alerts.check();
      } catch (error) {
        onAlertError(error);
      }
    }
    if (retention && Date.now() - retainedAt >= retentionIntervalMs) {
      retainedAt = Date.now();
      await retention.run({ onError: onRetentionError });
    }
    try {
      await delay(intervalMs, undefined, { signal });
    } catch {
      break;
    }
  }
}
async function main() {
  require('../../backend/src/config/env');
  const { runtimeConfig } = require('../node/workerConfig');
  const { getPrisma, disconnectDatabase } = require('../../backend/src/config/database');
  const config = runtimeConfig();
  if (!config.recoveryEpoch) throw new Error('AI_RECOVERY_EPOCH is required');
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await runSweeper(getPrisma(), config, {
      signal: abort.signal,
      onError: () => console.error('AI_SWEEPER_FAILED'),
      onExportError: () => console.error('AI_ANALYTICS_EXPORT_FAILED'),
      onAlertError: () => console.error('AI_ALERT_CHECK_FAILED'),
      onRetentionError: (_error, step) => console.error(`AI_RETENTION_FAILED ${step}`),
    });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await disconnectDatabase();
  }
}
if (require.main === module)
  main().catch(() => {
    console.error('AI_SWEEPER_STOPPED');
    process.exitCode = 1;
  });
module.exports = { runSweeper };
