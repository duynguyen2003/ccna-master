#!/usr/bin/env node
// OPS-02: budget use and cost by model and by group (account role, lab).
// Usage: pnpm ai:cost [--days 7] [--env <environment>] [--json]
// Read-only. Counts and micro-USD only; never prints user ids or text.
const { parseArgs } = require('node:util');

const pct = (value) => (value === null ? '–' : `${value}%`);

function window(name, w) {
  return `  ${name}: đã cam kết ${w.committedMicros}/${w.limitMicros ?? '–'} micro-USD (${pct(w.committedPercent)}), đã tiêu ${w.spentMicros}, đang giữ ${w.reservedMicros}`;
}

function row(label, r) {
  return `  ${label.padEnd(42)} ${String(r.calls).padStart(5)} lượt  ${String(r.costMicros).padStart(9)} micro-USD  lỗi ${r.failed}, không rõ ${r.unknown}, chưa đối soát ${r.unresolved} (giữ ${r.unresolvedHoldMicros})`;
}

function render(report) {
  const b = report.budget;
  return [
    `Môi trường ${report.window.environment}, ${report.window.days} ngày gần nhất`,
    `Công tắc: tiến trình AI ${b.runtimeEnabled === null ? 'không rõ' : b.runtimeEnabled ? 'BẬT' : 'TẮT'} (theo biến môi trường của shell này), nhận câu hỏi ${b.admissionEnabled ? 'BẬT' : 'TẮT'}, gọi AI ${b.dispatchEnabled ? 'BẬT' : 'TẮT'}${b.configured ? `, policy v${b.policyVersion}` : ', chưa có policy'}`,
    'Ngân sách hiện tại:',
    window('Ngày', b.day),
    window('Tháng', b.month),
    '',
    'Tổng:',
    row('Tất cả', report.total),
    '',
    'Theo model:',
    ...(report.byModel.length
      ? report.byModel.map((r) => row(`${r.provider}/${r.model} (${r.priceVersion})`, r))
      : ['  không có lượt gọi']),
    '',
    'Theo nhóm (vai trò, lab):',
    ...(report.byGroup.length
      ? report.byGroup.map((r) => row(`${r.role}, lab ${r.labId ?? '–'}`, r))
      : ['  không có lượt gọi']),
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({
    options: {
      days: { type: 'string', default: '7' },
      env: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  require('../../backend/src/config/env');
  const { getPrisma, disconnectDatabase } = require('../../backend/src/config/database');
  const { costReport } = require('../node/observability');
  const { runtimeConfig } = require('../node/workerConfig');
  const environment = values.env || process.env.AI_ENVIRONMENT || 'local';
  // AI_PRODUCTION_ENABLED and friends, read from this shell; only meaningful for its own environment.
  const runtime = runtimeConfig(process.env);
  try {
    const report = await costReport(getPrisma(), {
      environment,
      days: Number(values.days),
      runtimeEnabled: runtime.environment === environment ? runtime.enabled : undefined,
    });
    console.log(values.json ? JSON.stringify(report, null, 2) : render(report));
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(/^[A-Z][A-Z0-9_]{2,79}$/.test(error.code || '') ? error.code : 'AI_COST_FAILED');
    process.exitCode = 1;
  });
module.exports = { render };
