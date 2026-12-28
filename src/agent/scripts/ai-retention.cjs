#!/usr/bin/env node
// BE-08: deletion and retention.
// Usage:
//   pnpm ai:retention [status] [--json]          purge timeliness, read-only
//   pnpm ai:retention run                        one retention pass now (the sweeper runs it every minute)
//   pnpm ai:retention export-ledger --out FILE   deletion ledger to a file (ids and times only)
//   pnpm ai:retention apply-ledger FILE          after restoring an older backup: run its deletions again
// Never prints chat text, email or names. The ledger file holds user ids of deleted
// accounts: keep it with the backups, not in the repository.
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const duration = (seconds) =>
  seconds >= 3600
    ? `${(seconds / 3600).toFixed(1)} giờ`
    : seconds >= 60
      ? `${Math.round(seconds / 60)} phút`
      : `${seconds} giây`;

function render(s) {
  const p = s.policy;
  const line = (label, v) => `  ${label.padEnd(44)} đến hạn ${v.due}, quá hạn ${v.overdue}`;
  const lag = Object.entries(s.lag30d);
  return [
    `Thời hạn lưu: chat ${p.chatDays} ngày từ câu hỏi cuối, bản chụp ${p.snapshotDays} ngày, analytics ${p.analyticsDays} ngày, sổ xoá ${p.ledgerDays} ngày; xoá xong trong ${p.purgeSlaHours} giờ.`,
    line('Tài khoản đã xoá còn dữ liệu AI', s.accounts),
    line('Hội thoại hết hạn còn nội dung', s.chats),
    line('Bản chụp quá hạn', s.snapshots),
    line('Fact gửi AI quá hạn', s.facts),
    line('Biên nhận thô quá hạn', s.receipts),
    `  Sổ xoá chờ áp lại: ${s.ledgerPending}`,
    'Thời gian từ lúc yêu cầu xoá đến lúc xoá xong (30 ngày):',
    ...(lag.length
      ? lag.map(
          ([kind, v]) =>
            `  ${kind === 'ACCOUNT' ? 'Tài khoản' : 'Hội thoại'}: ${v.count} lần, p95 ${duration(v.p95Seconds)}, lâu nhất ${duration(v.maxSeconds)}`
        )
      : ['  chưa có lần xoá nào']),
    s.overdue ? `CẢNH BÁO: ${s.overdue} mục quá hạn xoá.` : 'Không có mục quá hạn xoá.',
  ].join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const [command = 'status', file] = positionals;
  if (!['status', 'run', 'export-ledger', 'apply-ledger'].includes(command))
    throw new Error('Usage: pnpm ai:retention [status|run|export-ledger --out FILE|apply-ledger FILE]');
  if (command === 'export-ledger' && !values.out) throw new Error('export-ledger needs --out FILE');
  if (command === 'apply-ledger' && !file) throw new Error('apply-ledger needs FILE');
  require('../../backend/src/config/env');
  const { getPrisma, disconnectDatabase } = require('../../backend/src/config/database');
  const { retentionService } = require('../node/retention');
  const config = {
    environment: process.env.AI_ENVIRONMENT || 'local',
    ownerSecret: process.env.AI_OWNER_SECRET,
  };
  const service = retentionService(getPrisma(), config);
  try {
    if (command === 'status') {
      const status = await service.status();
      console.log(values.json ? JSON.stringify(status, null, 2) : render(status));
      if (status.overdue) process.exitCode = 2;
    } else if (command === 'run') {
      const errors = [];
      const result = await service.run({ onError: (_e, step) => errors.push(step) });
      console.log(JSON.stringify({ ...result, failedSteps: errors }));
      if (errors.length) process.exitCode = 1;
    } else if (command === 'export-ledger') {
      const ledger = await service.exportLedger();
      const target = path.resolve(values.out);
      fs.writeFileSync(target, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      console.log(`Đã xuất ${ledger.entries.length} mục sổ xoá vào ${target}`);
    } else {
      const result = await service.applyLedger(fs.readFileSync(path.resolve(file), 'utf8'));
      console.log(
        `Đã áp lại: ${result.conversations} hội thoại, ${result.accounts} tài khoản; bỏ qua ${result.skipped} mục không còn trong DB.`
      );
    }
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.code === 'AI_INVALID_LEDGER' ? error.message : `AI_RETENTION_FAILED: ${error.message}`);
    process.exitCode = 1;
  });
module.exports = { render };
