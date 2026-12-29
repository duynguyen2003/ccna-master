#!/usr/bin/env node
// OPS-04 load stack: real PostgreSQL, two real backend replicas behind Nginx, two real AI
// worker processes (each with its sweeper), and the real Python service with only the
// Google API replaced. Owns only the processes it starts and stops them on SIGINT/SIGTERM.
//
//   node src/agent/tests/load/stack.cjs [--edge current|<file>] [--vendor-delay ms]
//
// --edge picks the Nginx policy under test: `current` is docker/nginx.scale.conf as it is in
// this checkout; any other value is a path to another policy file written the same way.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '../../../..');
const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((arg, i, all) => (arg.startsWith('--') ? [arg.slice(2), all[i + 1]] : null))
    .filter(Boolean)
);
const ports = {
  edge: Number(process.env.OPS04_EDGE_PORT || 8088),
  backends: [5101, 5102],
  python: Number(process.env.OPS04_PYTHON_PORT || 8011),
};
const stateFile = process.env.OPS04_STATE_FILE || path.join(os.tmpdir(), 'ops04-stack.json');

const env = {
  ...process.env,
  OPS04_LOAD_STACK: '1',
  DATABASE_URL:
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgres@127.0.0.1:5432/ai_lab_be01_fresh_10ad',
  NODE_ENV: 'test',
  JWT_SECRET: 'ops04-load-jwt-secret-at-least-32-characters',
  // Nginx is the only way in, one hop, as in compose.yaml.
  TRUST_PROXY: '1',
  CORS_ORIGIN: 'http://127.0.0.1:3000',
  LAB_AI_MODE: 'deterministic',
  AI_WORKER_MODE: 'python-gemini',
  AI_ENVIRONMENT: 'load',
  AI_RECOVERY_EPOCH: 'epoch_ops04',
  AI_OWNER_SECRET: 'ops04-load-owner-secret-at-least-32-characters',
  AI_SERVICE_SECRET: 'ops04-load-service-secret-at-least-32-chars',
  GEMINI_API_KEY: 'synthetic-ops04-key-never-sent-to-a-vendor',
  AI_ANALYZE_URL: `http://127.0.0.1:${ports.python}/internal/v1/lab-assistant/analyze`,
  AI_INTERNAL_URL: `http://127.0.0.1:${ports.backends[0]}/internal/v1/ai`,
  AI_STATUS_STREAM_ENABLED: 'true',
  // Production default per process (src/backend/src/config/database.js).
  DATABASE_POOL_MAX: process.env.DATABASE_POOL_MAX || '5',
};
Object.assign(process.env, env);
const { assertLoadDatabase } = require('./loadGuard.cjs');
const database = assertLoadDatabase(env);
const preload = path.join(__dirname, 'loadGuard.cjs');
const children = [];
const pids = {};
let stopping = false;
const log = (line) => console.log(`[ops04-stack] ${line}`);

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { cwd: root, env, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${commandArgs[0]} failed`);
}

async function resetDatabase() {
  const { Client } = require('pg');
  const client = new Client({ connectionString: database.toString() });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
  run(path.join(root, 'node_modules/.bin/prisma'), ['migrate', 'deploy']);
}

// The AI limits are the ones in production-policy.example.json, so the queue behaves the way
// it would for a real class; OPS04_AI_CONCURRENCY can widen the provider slots for a run.
async function seed() {
  const { getPrisma, disconnectDatabase } = require('../../../backend/src/config/database');
  const { runtimeConfig } = require('../../node/workerConfig');
  const { labs } = require('../../fixtures/labs/disc03');
  const policy = require('../../production-policy.example.json');
  const db = getPrisma();
  const fixture = labs[0];
  await db.course.create({
    data: {
      id: 'ops04-c1',
      code: 'ITN',
      title: 'OPS-04 Lớp thử tải',
      description: 'Khóa học thử cho kiểm tải.',
      status: 'PUBLISHED',
      orderIndex: 1,
    },
  });
  await db.module.create({
    data: { id: 'ops04-m1', courseId: 'ops04-c1', title: 'Địa chỉ IPv4', orderIndex: 1 },
  });
  const lab = await db.lab.create({
    data: {
      title: fixture.title,
      objective: fixture.objective,
      category: 'Routing',
      labType: 'CLI_SIMULATION',
      status: 'PUBLISHED',
      simulatorVersion: fixture.simulatorVersion,
      commandProfile: fixture.commandProfile,
      initialState: fixture.initialState,
      gradingSpec: fixture.gradingSpec,
      courseId: 'ops04-c1',
      moduleId: 'ops04-m1',
      accessPolicy: { mode: 'OPEN', lessonIds: [], requiredForCompletion: true },
    },
  });
  const provider = runtimeConfig().providers['local-gemini-v1'];
  await db.aiRuntimePolicy.create({
    data: {
      environment: 'load',
      admissionEnabled: true,
      dispatchEnabled: true,
      providerConfigId: 'local-gemini-v1',
      limits: {
        ...policy.limits,
        // The fake vendor costs nothing; a day of a 100-learner class must not hit the cap.
        globalDayMicros: 50_000_000,
        globalMonthMicros: 100_000_000,
        maxCostMicros: 5800,
        globalConcurrency: Number(
          process.env.OPS04_AI_CONCURRENCY || policy.limits.globalConcurrency
        ),
        versions: { ...provider.versions, appCommit: '0'.repeat(40) },
      },
      eligibilityRules: { studentAccess: true, userIds: [], labIds: [lab.id] },
    },
  });
  await disconnectDatabase();
  return { labId: lab.id, limits: policy.limits };
}

function startChild(name, command, commandArgs, options = {}) {
  const child = spawn(command, commandArgs, {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  const quiet = process.env.OPS04_VERBOSE !== '1';
  const prefix = (chunk) =>
    chunk
      .toString()
      .split('\n')
      .filter(Boolean)
      // Request logs at load are noise; keep warnings, errors and start-up lines.
      .filter(
        (line) => !quiet || !/^\s*(GET|POST|PUT|PATCH|DELETE) |"statusCode":[23]\d\d/.test(line)
      )
      .forEach((line) => console.log(`[${name}] ${line}`));
  child.stdout.on('data', prefix);
  child.stderr.on('data', prefix);
  child.once('exit', (code, signal) => {
    if (!stopping) {
      log(`${name} exited (${code ?? signal})`);
      void shutdown(1);
    }
  });
  children.push(child);
  pids[name] = child.pid;
  return child;
}

async function waitFor(url, name) {
  for (let n = 0; n < 240; n++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not ready yet */
    }
    await delay(250);
  }
  throw new Error(`${name} did not become ready`);
}

function startPython() {
  const { pythonEnvironment } = require('../../scripts/start-python.cjs');
  const project = path.join(root, 'src/agent/python');
  const executable =
    process.env.OPS04_PYTHON ||
    path.join(project, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!fs.existsSync(executable))
    throw new Error('Python environment missing; run uv sync --project src/agent/python --frozen');
  startChild('python', executable, ['tests/fixtures/run_service.py'], {
    cwd: project,
    env: {
      ...pythonEnvironment(env),
      PYTHONPATH: project,
      PY02_VENDOR_MODE: 'good',
    },
  });
}

// The policy file is used as written. Only what Docker provides is swapped for local values:
// the upstream names become the two local replicas, the listen port moves off 80, and the
// static frontend block goes (the load test drives the API only).
function edgeConfig(policyPath, workDir) {
  let site = fs.readFileSync(policyPath, 'utf8');
  if (!/server backend:5000;/.test(site)) throw new Error(`${policyPath}: no backend upstream`);
  site = site
    .replace(
      /server backend:5000;/,
      ports.backends.map((port) => `server 127.0.0.1:${port};`).join('\n    ')
    )
    .replace(/listen 80;/, `listen 127.0.0.1:${ports.edge};`)
    .replace(/^\s*root .*$/m, '')
    .replace(/^\s*index index\.html;$/m, '')
    .replace(/^\s*location \/ \{ try_files[^}]*\}$/m, '');
  for (const dir of ['logs', 'tmp']) fs.mkdirSync(path.join(workDir, dir), { recursive: true });
  return `worker_processes 2;
pid ${workDir}/nginx.pid;
error_log ${workDir}/logs/error.log warn;
events { worker_connections 4096; }
http {
  client_body_temp_path ${workDir}/tmp/body;
  proxy_temp_path ${workDir}/tmp/proxy;
  fastcgi_temp_path ${workDir}/tmp/fastcgi;
  uwsgi_temp_path ${workDir}/tmp/uwsgi;
  scgi_temp_path ${workDir}/tmp/scgi;
  log_format ops04 '$remote_addr $status $request_method $uri $request_time limit=$limit_req_status';
  access_log ${workDir}/logs/access.log ops04;
${site}
}
`;
}

function startEdge() {
  const choice = args.edge || 'current';
  const policyPath =
    choice === 'current' ? path.join(root, 'docker/nginx.scale.conf') : path.resolve(choice);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops04-nginx-'));
  const conf = path.join(workDir, 'nginx.conf');
  fs.writeFileSync(conf, edgeConfig(policyPath, workDir));
  const nginx = process.env.OPS04_NGINX || 'nginx';
  run(nginx, ['-t', '-p', workDir, '-c', conf]);
  startChild('nginx', nginx, ['-p', workDir, '-c', conf, '-g', 'daemon off;']);
  return { policy: policyPath, workDir };
}

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children.reverse()) child.kill('SIGTERM');
  await delay(1000);
  fs.rmSync(stateFile, { force: true });
  process.exit(code);
}
process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

async function main() {
  log(`database ${database.pathname.slice(1)}`);
  await resetDatabase();
  const seeded = await seed();
  log(`seeded lab ${seeded.labId}`);
  startPython();
  await waitFor(`http://127.0.0.1:${ports.python}/health/ready`, 'python');
  if (args['vendor-delay'])
    await fetch(`http://127.0.0.1:${ports.python}/test/vendor-delay/${args['vendor-delay']}`, {
      method: 'POST',
    });
  ports.backends.forEach((port, i) =>
    startChild(`backend${i + 1}`, process.execPath, ['-r', preload, 'src/backend/src/Server.js'], {
      env: { ...env, BACKEND_PORT: String(port) },
    })
  );
  for (const port of ports.backends)
    await waitFor(`http://127.0.0.1:${port}/api/health/ready`, `backend ${port}`);
  for (const n of [1, 2])
    startChild(`worker${n}`, process.execPath, ['-r', preload, 'src/agent/workers/aiWorker.js']);
  const edge = startEdge();
  await waitFor(`http://127.0.0.1:${ports.edge}/api/health/ready`, 'nginx');
  const state = {
    edge: `http://127.0.0.1:${ports.edge}`,
    backends: ports.backends.map((port) => `http://127.0.0.1:${port}`),
    python: `http://127.0.0.1:${ports.python}`,
    databaseUrl: database.toString(),
    policy: path.relative(root, edge.policy),
    nginxLogs: path.join(edge.workDir, 'logs'),
    pids,
    ...seeded,
  };
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  log(`ready: edge ${state.edge} policy ${state.policy}; state ${stateFile}`);
}

main().catch((error) => {
  console.error(`[ops04-stack] ${error.message}`);
  void shutdown(1);
});
