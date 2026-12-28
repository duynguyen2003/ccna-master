#!/usr/bin/env node
// QA-02 E2E stack: real PostgreSQL, real backend (src/backend), real Python service with the
// Google API replaced inside run_service.py, real worker and sweeper, and the production
// frontend bundle. Only the AI vendor is fake. Owns only the processes it starts.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '../../../..');
const ports = {
  backend: Number(process.env.QA02_BACKEND_PORT || 5000),
  python: Number(process.env.QA02_PYTHON_PORT || 8001),
  frontend: Number(process.env.QA02_FRONTEND_PORT || 3000),
  control: Number(process.env.QA02_CONTROL_PORT || 5099),
};

const env = {
  ...process.env,
  QA02_E2E_STACK: '1',
  DATABASE_URL:
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgres@127.0.0.1:5432/ai_lab_be01_fresh_e2e',
  NODE_ENV: 'test',
  JWT_SECRET: 'qa02-e2e-jwt-secret-at-least-32-characters',
  BACKEND_PORT: String(ports.backend),
  CORS_ORIGIN: `http://localhost:${ports.frontend},http://127.0.0.1:${ports.frontend}`,
  LAB_AI_MODE: 'deterministic',
  AI_WORKER_MODE: 'python-gemini',
  AI_ENVIRONMENT: 'e2e',
  AI_RECOVERY_EPOCH: 'epoch_qa02',
  AI_OWNER_SECRET: 'qa02-e2e-owner-secret-at-least-32-characters',
  AI_SERVICE_SECRET: 'qa02-e2e-service-secret-at-least-32-chars',
  GEMINI_API_KEY: 'synthetic-qa02-key-never-sent-to-a-vendor',
  AI_ANALYZE_URL: `http://127.0.0.1:${ports.python}/internal/v1/lab-assistant/analyze`,
  AI_INTERNAL_URL: `http://127.0.0.1:${ports.backend}/internal/v1/ai`,
  AI_STATUS_STREAM_ENABLED: 'true',
  DATABASE_POOL_MAX: '4',
};
Object.assign(process.env, env);
const { assertE2eDatabase } = require('./stackGuard.cjs');
const database = assertE2eDatabase(env);
const preload = path.join(__dirname, 'stackGuard.cjs');
const children = [];
const log = (line) => console.log(`[qa02-stack] ${line}`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed`);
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

async function seed() {
  const { getPrisma } = require('../../../backend/src/config/database');
  const { runtimeConfig } = require('../../node/workerConfig');
  const { labs } = require('../../fixtures/labs/disc03');
  const db = getPrisma();
  const fixture = labs[0];
  await db.course.create({
    data: {
      id: 'qa02-c1',
      code: 'ITN',
      title: 'QA-02 Nhập môn mạng',
      description: 'Khóa học thử cho kiểm thử trọn luồng.',
      status: 'PUBLISHED',
      orderIndex: 1,
    },
  });
  await db.module.create({
    data: { id: 'qa02-m1', courseId: 'qa02-c1', title: 'Địa chỉ IPv4', orderIndex: 1 },
  });
  await db.lesson.create({
    data: {
      moduleId: 'qa02-m1',
      title: 'Địa chỉ IPv4 và interface',
      orderIndex: 1,
      contentHtml: '<p>Bài học thử của QA-02.</p>',
    },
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
      courseId: 'qa02-c1',
      moduleId: 'qa02-m1',
      accessPolicy: { mode: 'OPEN', lessonIds: [], requiredForCompletion: true },
    },
  });
  const config = runtimeConfig();
  const provider = config.providers['local-gemini-v1'];
  await db.aiRuntimePolicy.create({
    data: {
      environment: 'e2e',
      admissionEnabled: true,
      dispatchEnabled: true,
      providerConfigId: 'local-gemini-v1',
      limits: {
        userMinute: 30,
        userDay: 100,
        globalDayMicros: 500000,
        globalMonthMicros: 1000000,
        maxCostMicros: 5800,
        globalConcurrency: 2,
        versions: { ...provider.versions, appCommit: '0'.repeat(40) },
      },
      eligibilityRules: { studentAccess: true, userIds: [], labIds: [lab.id] },
    },
  });
  return { labId: lab.id };
}

function startChild(name, command, args, options) {
  const child = spawn(command, args, {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  const prefix = (chunk) =>
    chunk
      .toString()
      .split('\n')
      .filter(Boolean)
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
    process.env.QA02_PYTHON ||
    path.join(project, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!fs.existsSync(executable))
    throw new Error('Python environment missing; run uv sync --project src/agent/python --frozen');
  startChild('python', executable, ['tests/fixtures/run_service.py'], {
    cwd: project,
    env: { ...pythonEnvironment(env), PYTHONPATH: project, PY02_VENDOR_MODE: 'good' },
  });
}

// Worker and sweeper run in this process so the control endpoint can pause the worker,
// the way GATE-01 stopped it to keep a question QUEUED. Their code is the production code.
const workerState = { paused: false, ticks: 0, lastError: null };
// A tick already inside claim() could still take a request inserted after the pause, so the
// pause is acknowledged only once that tick has finished.
let inFlight = Promise.resolve();
let stopping = false;
const sweepAbort = new AbortController();
function startWorker() {
  const { getPrisma } = require('../../../backend/src/config/database');
  const { runtimeConfig } = require('../../node/workerConfig');
  const { createWorker, workerAnalyze, isDatabaseTimeout } = require('../../workers/aiWorker');
  const { runSweeper } = require('../../workers/aiSweeper');
  const config = runtimeConfig();
  if (!config.enabled) throw new Error('E2E worker config is not enabled');
  const worker = createWorker(getPrisma(), config, { analyze: workerAnalyze(env) });
  void (async () => {
    while (!stopping) {
      if (!workerState.paused) {
        inFlight = worker.tick().then(
          () => {
            workerState.ticks++;
          },
          (error) => {
            workerState.lastError = error.code || error.name;
            if (!isDatabaseTimeout(error)) log(`worker error ${workerState.lastError}`);
          }
        );
        await inFlight;
      }
      await delay(200);
    }
  })();
  void runSweeper(getPrisma(), config, {
    signal: sweepAbort.signal,
    intervalMs: 1000,
    onError: () => log('AI_SWEEPER_FAILED'),
  });
}

function startFrontend() {
  const express = require('express');
  const build = path.join(root, 'src/frontend/build');
  if (!fs.existsSync(path.join(build, 'index.html')))
    throw new Error('Frontend build missing; run pnpm build first');
  const app = express();
  app.use(express.static(build, { index: false }));
  app.get(/.*/, (req, res) => res.sendFile(path.join(build, 'index.html')));
  return new Promise((resolve) => app.listen(ports.frontend, '127.0.0.1', resolve));
}

function startControl(seeded) {
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'GET' && req.url === '/health') return reply(200, { ok: true, ...seeded });
      if (req.method === 'POST' && req.url === '/worker/pause') {
        workerState.paused = true;
        await inFlight;
        return reply(200, workerState);
      }
      if (req.method === 'POST' && req.url === '/worker/resume') {
        workerState.paused = false;
        return reply(200, workerState);
      }
      const delayMatch = req.url.match(/^\/vendor\/delay\/(\d+)$/);
      if (req.method === 'POST' && delayMatch) {
        const set = await fetch(
          `http://127.0.0.1:${ports.python}/test/vendor-delay/${delayMatch[1]}`,
          { method: 'POST' }
        );
        return reply(set.status, await set.json());
      }
      if (req.method === 'GET' && req.url === '/vendor/stats') {
        const stats = await fetch(`http://127.0.0.1:${ports.python}/test/stats`);
        return reply(200, await stats.json());
      }
      if (req.method === 'GET' && req.url.startsWith('/db/requests')) {
        const { getPrisma } = require('../../../backend/src/config/database');
        const rows = await getPrisma().aiRequest.findMany({
          orderBy: { createdAt: 'asc' },
          select: { id: true, userId: true, status: true, attemptId: true, errorCode: true },
        });
        return reply(200, rows);
      }
      if (req.method === 'POST' && req.url === '/auth/session') {
        // A signed-in student without another trip through the 10-per-15-minutes login limit.
        // Register and log-in themselves are covered through the UI in journey.spec.cjs.
        const { getPrisma } = require('../../../backend/src/config/database');
        const { createAccessToken } = require('../../../backend/src/security/session');
        const user = await getPrisma().user.create({
          data: {
            email: `qa02-session-${Date.now()}@example.invalid`,
            passwordHash: 'not-used-by-qa02-session',
            fullName: 'Học viên điện thoại',
            role: 'STUDENT',
          },
        });
        const { passwordHash: _, ...safe } = user;
        return reply(200, { accessToken: createAccessToken(user), user: safe });
      }
      if (req.method === 'POST' && req.url.startsWith('/db/legacy-member')) {
        // Old rows may still carry members from before the members feature was removed
        // (GATE-01 §7). They must not grant access to anyone.
        const query = new URL(req.url, 'http://control').searchParams;
        const { getPrisma } = require('../../../backend/src/config/database');
        await getPrisma().labAttempt.update({
          where: { id: query.get('attempt') },
          data: { members: [Number(query.get('user'))] },
        });
        return reply(200, { ok: true });
      }
      reply(404, { error: 'unknown' });
    } catch (error) {
      reply(500, { error: error.code || error.name });
    }
  });
  return new Promise((resolve) => server.listen(ports.control, '127.0.0.1', resolve));
}

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  sweepAbort.abort();
  for (const child of children.reverse()) child.kill('SIGTERM');
  await delay(500);
  process.exit(code);
}
process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

async function main() {
  log(`database ${database.pathname.slice(1)}`);
  await resetDatabase();
  const seeded = await seed();
  log(`seeded lab ${seeded.labId}`);
  startChild('backend', process.execPath, ['-r', preload, 'src/backend/src/Server.js'], { env });
  startPython();
  await waitFor(`http://127.0.0.1:${ports.backend}/api/health/ready`, 'backend');
  await waitFor(`http://127.0.0.1:${ports.python}/health/ready`, 'python');
  startWorker();
  await startFrontend();
  await startControl(seeded);
  log(`ready: frontend http://localhost:${ports.frontend} control ${ports.control}`);
}

main().catch((error) => {
  console.error(`[qa02-stack] ${error.message}`);
  void shutdown(1);
});
