#!/usr/bin/env node
// OPS-02: look up one AI request by id for operators.
// Usage: pnpm ai:trace <requestId> [--json]
// Shows lifecycle, provider call states, usage, cost and outbox event types.
// Never prints the question, lab snapshot, analyze input, model output or user ids.
const { parseArgs } = require('node:util');

const usd = (value) => (value === null ? '–' : `${value} micro-USD`);
const ms = (value) => (value === null ? '–' : `${value} ms`);

function render(t) {
  const lines = [
    `Yêu cầu ${t.requestId}`,
    `  Trạng thái: ${t.status}${t.errorCode ? ` (${t.errorCode})` : ''}, ý định ${t.intent}, gợi ý mức ${t.hintLevel}`,
    `  Lab: ${t.labId ?? '–'}, vai trò: ${t.role ?? '–'}, nội dung đã xoá: ${t.contentPurged ? 'có' : 'không'}`,
    `  Phiên bản: ${Object.entries(t.versions)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ')}`,
    `  Worker: ${t.workerId ?? '–'}, lease ${t.leaseVersion}, trần chi phí ${usd(t.maxCostMicros)}`,
    `  Thời gian: tạo ${t.times.createdAt}, chờ ${ms(t.times.queueMs)}, tổng ${ms(t.times.totalMs)}`,
    '',
    `Lần gọi AI (${t.calls.length}):`,
    ...t.calls.map(
      (c) =>
        `  ${c.callId} ${c.state} ${c.provider}/${c.model} giá ${c.priceVersion}; usage ${c.usageStatus}, chi phí ${usd(c.costMicros)}; token in/out/think ${c.tokens.input ?? '–'}/${c.tokens.output ?? '–'}/${c.tokens.reasoning ?? '–'}; gọi ${ms(c.providerMs)}${c.finishReason ? `; kết thúc ${c.finishReason}` : ''}${c.suppressionReason ? `; chặn ${c.suppressionReason}` : ''}${c.providerRequestId ? `; mã nhà cung cấp ${c.providerRequestId}` : ''}`
    ),
    '',
    'Giữ ngân sách:',
    ...t.reservations.map(
      (r) =>
        `  ${r.scope.padEnd(13)} ${r.status.padEnd(9)} giữ ${usd(r.reservedMicros)}, quyết toán ${usd(r.settledMicros)}`
    ),
    '',
    `Sự kiện: ${t.events.map((e) => e.type).join(' → ') || 'không có'}`,
  ];
  return lines.join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean', default: false } },
  });
  if (positionals.length !== 1) throw Object.assign(new Error(), { code: 'AI_TRACE_USAGE' });
  require('../../backend/src/config/env');
  const { getPrisma, disconnectDatabase } = require('../../backend/src/config/database');
  const { traceRequest } = require('../node/observability');
  try {
    const trace = await traceRequest(getPrisma(), positionals[0]);
    console.log(values.json ? JSON.stringify(trace, null, 2) : render(trace));
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(
      error.code === 'AI_TRACE_USAGE'
        ? 'Usage: pnpm ai:trace <requestId> [--json]'
        : /^[A-Z][A-Z0-9_]{2,79}$/.test(error.code || '')
          ? error.code
          : 'AI_TRACE_FAILED'
    );
    process.exitCode = 1;
  });
module.exports = { render };
