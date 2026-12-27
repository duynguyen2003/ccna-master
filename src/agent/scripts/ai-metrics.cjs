#!/usr/bin/env node
// BE-07: read-only pseudonymous metrics from ai_analytics_events.
// Usage: pnpm ai:metrics [--days 30] [--lab <id>] [--json]
// Prints counts, sample size and missing-data notes; never prints user ids or text.
const { parseArgs } = require('node:util');

const steps = {
  panel: 'Mở khung trợ lý',
  accepted: 'Gửi câu hỏi',
  viewed: 'Xem câu trả lời',
  recovered: 'Bài chuyển sang đạt ≤15 phút',
};

function render(metrics) {
  const first = metrics.funnel[0].attempts;
  const lines = [
    `Cửa sổ: ${metrics.window.days} ngày${metrics.window.labId ? `, lab ${metrics.window.labId}` : ''}`,
    `Cỡ mẫu: ${metrics.sample.attempts} lượt làm bài, ${metrics.sample.actors} người học, ${metrics.sample.events} sự kiện`,
    '',
    'Đường đi (mỗi bước tính lượt đã qua mọi bước trước):',
    ...metrics.funnel.map(
      (row) =>
        `  ${steps[row.step].padEnd(30)} ${String(row.attempts).padStart(5)}  ${first ? `${Math.round((row.attempts / first) * 100)}%` : '–'}`
    ),
    '',
    `Đánh giá: ${metrics.feedback.helpful} hữu ích / ${metrics.feedback.unhelpful} chưa hữu ích, trên ${metrics.feedback.viewedAnswers} câu trả lời đã xem`,
    ...Object.entries(metrics.feedback.reasons).map(([code, n]) => `  ${code}: ${n}`),
    `Kết thúc yêu cầu: ${JSON.stringify(metrics.outcomes)}`,
    `Dữ liệu thiếu: ${JSON.stringify(metrics.missing)}`,
    `Lưu ý: ${metrics.warnings.length ? metrics.warnings.join(', ') : 'không có'}`,
  ];
  return lines.join('\n');
}

async function main() {
  const { values } = parseArgs({
    options: {
      days: { type: 'string', default: '30' },
      lab: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  require('../../backend/src/config/env');
  const { getPrisma, disconnectDatabase } = require('../../backend/src/config/database');
  const { analyticsMetrics } = require('../node/analytics');
  try {
    const metrics = await analyticsMetrics(getPrisma(), {
      days: Number(values.days),
      labId: values.lab === undefined ? null : Number(values.lab),
    });
    console.log(values.json ? JSON.stringify(metrics, null, 2) : render(metrics));
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.code || 'AI_METRICS_FAILED');
    process.exitCode = 1;
  });
module.exports = { render };
