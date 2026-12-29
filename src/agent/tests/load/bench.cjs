#!/usr/bin/env node
// OPS-04: run the whole capacity matrix, each scenario on a fresh stack and database so the
// per-address counters of one run do not leak into the next.
//
//   node src/agent/tests/load/bench.cjs --out <dir> [--duration 180] [--edge current|<file>]
//        [--only 50-shared,replicas] [--vendor-delay 1500]
//
// Writes one JSON per scenario into --out and prints each summary table.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((arg, i, all) => (arg.startsWith('--') ? [arg.slice(2), all[i + 1]] : null))
    .filter(Boolean)
);
const out = path.resolve(args.out || path.join(os.tmpdir(), 'ops04-results'));
const duration = String(args.duration || 180);
const stateFile = path.join(os.tmpdir(), `ops04-stack-${process.pid}.json`);
const env = { ...process.env, OPS04_STATE_FILE: stateFile };

const scenarios = [
  { name: 'replicas', run: ['--check', 'replicas'] },
  ...[20, 50, 100].flatMap((users) =>
    ['distinct', 'shared'].map((profile) => ({
      name: `${users}-${profile}`,
      run: ['--users', String(users), '--profile', profile, '--duration', duration],
    }))
  ),
  // The same 50 learners without AI questions: the CLI baseline for the "core CLI impact" SLO.
  {
    name: '50-distinct-noai',
    run: [
      '--users',
      '50',
      '--profile',
      'distinct',
      '--duration',
      duration,
      '--ai-every',
      '1000000',
    ],
  },
  // 50 learners arriving within 3 seconds behind one address: the edge and admission must
  // push back cleanly, not crash or let requests through past their slots.
  {
    name: 'burst-50-shared',
    run: [
      '--users',
      '50',
      '--profile',
      'shared',
      '--ramp',
      '3',
      '--duration',
      '60',
      '--ai-every',
      '5',
    ],
  },
].filter((s) => !args.only || args.only.split(',').includes(s.name));

async function withStack(fn) {
  fs.rmSync(stateFile, { force: true });
  const stackArgs = [path.join(__dirname, 'stack.cjs'), '--edge', args.edge || 'current'];
  stackArgs.push('--vendor-delay', String(args['vendor-delay'] || 1500));
  const stack = spawn(process.execPath, stackArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [];
  const keep = (chunk) => lines.push(...chunk.toString().split('\n').filter(Boolean));
  stack.stdout.on('data', keep);
  stack.stderr.on('data', keep);
  try {
    for (let n = 0; n < 240 && !fs.existsSync(stateFile); n++) {
      if (stack.exitCode !== null) break;
      await delay(500);
    }
    if (!fs.existsSync(stateFile))
      throw new Error(`stack did not start:\n${lines.slice(-20).join('\n')}`);
    return await fn();
  } finally {
    stack.kill('SIGTERM');
    await new Promise((resolve) =>
      stack.exitCode !== null ? resolve() : stack.once('exit', resolve)
    );
    const warnings = lines.filter(
      (l) => /warn|error|exited/i.test(l) && !/REQUEST LOG|ai\.request\.outcome/.test(l)
    );
    if (warnings.length)
      console.log(`stack warnings (${warnings.length}):\n${warnings.slice(-10).join('\n')}`);
  }
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  for (const scenario of scenarios) {
    console.log(`\n=== ${scenario.name}`);
    await withStack(async () => {
      const file = path.join(out, `${scenario.name}.json`);
      const result = spawnSync(
        process.execPath,
        [path.join(__dirname, 'run.cjs'), ...scenario.run, '--out', file],
        { env, stdio: 'inherit' }
      );
      if (result.status !== 0) process.exitCode = 1;
    });
  }
  console.log(`\nresults in ${out}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
