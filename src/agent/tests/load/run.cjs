#!/usr/bin/env node
// OPS-04 load driver. Runs against a stack started by stack.cjs (reads its state file).
//
//   node src/agent/tests/load/run.cjs --users 50 --profile shared --duration 180 [--out file]
//   node src/agent/tests/load/run.cjs --check replicas
//
// Each virtual learner registers and logs in through Nginx, opens the lab, polls the lab
// state every 3 seconds the way the workspace does, types a CLI command every 6–15 seconds
// and asks the AI every --ai-every seconds, following its answer until it ends.
// --profile shared sends every learner from 127.0.0.1 (a class behind one wifi address);
// --profile distinct gives each learner its own loopback address 127.0.1.N.
// Every response is counted by kind, status and the layer that answered it: `edge` when
// Nginx refused it (EDGE_RATE_LIMITED or Nginx's own error page), `app` otherwise.
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((arg, i, all) => (arg.startsWith('--') ? [arg.slice(2), all[i + 1]] : null))
    .filter(Boolean)
);
const stateFile = process.env.OPS04_STATE_FILE || `${os.tmpdir()}/ops04-stack.json`;
const stack = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const CONTRACT = '1.0.0'; // AI contract version, as in tests/e2e/helpers.cjs
const AI_TERMINAL = new Set([
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'REVOKED',
  'DELETED',
  'OUTCOME_UNKNOWN',
]);
const COMMANDS = [
  'enable',
  'show ip interface brief',
  'show running-config',
  'configure terminal',
  'interface GigabitEthernet0/0',
  'no shutdown',
  'end',
  'show interfaces',
];
const QUESTIONS = [
  'Vì sao PC1 chưa ping được gateway?',
  'Interface nào đang bị tắt?',
  'Mình nên kiểm tra gì tiếp theo?',
];

const opts = {
  users: Number(args.users || 20),
  profile: args.profile || 'distinct',
  duration: Number(args.duration || 120) * 1000,
  rampMs: Number(args.ramp || 20) * 1000,
  aiEveryMs: Number(args['ai-every'] || 120) * 1000,
  pollMs: Number(args.poll || 3) * 1000,
  base: args.base || stack.edge,
  seed: args.seed || 'ops04',
};

// ---- measurement ---------------------------------------------------------------------
const samples = new Map(); // kind -> latencies (ms) of answered requests
const counts = new Map(); // `${kind} ${status} ${layer}` -> n
const perUser = new Map(); // user index -> { offered, accepted, rejected }
const ai = { asked: 0, admitted: 0, refused: new Map(), finished: new Map(), latencies: [] };
const resources = [];
const errors = new Map();

function note(kind, status, layer, ms, user) {
  const key = `${kind} ${status} ${layer}`;
  counts.set(key, (counts.get(key) || 0) + 1);
  if (status > 0) {
    if (!samples.has(kind)) samples.set(kind, []);
    samples.get(kind).push(ms);
  }
  const u = perUser.get(user) || { offered: 0, accepted: 0, rejected: 0, edge429: 0, app429: 0 };
  u.offered++;
  if (status >= 200 && status < 400) u.accepted++;
  else u.rejected++;
  if (status === 429) u[layer === 'edge' ? 'edge429' : 'app429']++;
  perUser.set(user, u);
}

function layerOf(status, body, headers) {
  if (headers['x-rate-limit-layer'] === 'edge') return 'edge';
  if (typeof body === 'string' && /EDGE_RATE_LIMITED|<center>nginx/i.test(body)) return 'edge';
  if (status === 502 || status === 503 || status === 504) return 'edge';
  return 'app';
}

function request(agent, method, url, { token, body, kind, user, headers = {} } = {}) {
  const started = performance.now();
  const target = new URL(url, opts.base);
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve) => {
    const req = http.request(
      target,
      {
        method,
        agent,
        headers: {
          accept: 'application/json',
          ...(payload && { 'content-type': 'application/json', 'content-length': payload.length }),
          ...(token && { authorization: `Bearer ${token}` }),
          ...headers,
        },
        timeout: 30000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          const layer = layerOf(res.statusCode, text, res.headers);
          note(kind, res.statusCode, layer, performance.now() - started, user);
          resolve({ status: res.statusCode, json, text, layer, headers: res.headers });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('TIMEOUT')));
    req.on('error', (error) => {
      const code = error.code || error.message;
      errors.set(code, (errors.get(code) || 0) + 1);
      note(kind, 0, 'network', performance.now() - started, user);
      resolve({ status: 0, error: code });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

const jitter = (ms) => ms * (0.7 + Math.random() * 0.6);
const addressFor = (i) =>
  opts.profile === 'shared' ? '127.0.0.1' : `127.0.${1 + Math.floor(i / 250)}.${1 + (i % 250)}`;

// ---- one learner ---------------------------------------------------------------------
async function learner(i, stopAt) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4, localAddress: addressFor(i) });
  const call = (method, url, extra = {}) => request(agent, method, url, { ...extra, user: i });
  const who = {
    fullName: `Học viên tải ${i + 1}`,
    email: `ops04-${opts.seed}-${i}-${Date.now()}@example.invalid`,
    password: 'Ops04-Load-Password!',
  };
  const reg = await call('POST', '/api/auth/register', { body: who, kind: 'register' });
  if (reg.status !== 201) return { i, stage: 'register', status: reg.status, layer: reg.layer };
  const login = await call('POST', '/api/auth/login', {
    body: { email: who.email, password: who.password },
    kind: 'login',
  });
  if (login.status !== 200) return { i, stage: 'login', status: login.status, layer: login.layer };
  const token = login.json.accessToken;
  const start = await call('POST', `/api/lab-attempts/labs/${stack.labId}/start`, {
    token,
    kind: 'lab-start',
  });
  if (start.status !== 201 && start.status !== 200)
    return { i, stage: 'lab-start', status: start.status, layer: start.layer };
  const attempt = start.json.data;
  let revision = attempt.state?.revision ?? 0;
  let after = 0;
  let nextCommand = Date.now() + jitter(10000);
  let nextAi = Date.now() + Math.random() * opts.aiEveryMs;
  let commandIndex = 0;
  let pending = null; // { id, since }
  const aiHeaders = { 'x-ai-contract-version': CONTRACT };

  while (Date.now() < stopAt) {
    const poll = await call('GET', `/api/lab-attempts/${attempt.id}?after=${after}&deviceId=R1`, {
      token,
      kind: 'poll',
    });
    if (poll.status === 200) {
      revision = poll.json.data?.state?.revision ?? revision;
      after = poll.json.data?.lastSequence ?? after;
    }
    if (Date.now() >= nextCommand) {
      const command = COMMANDS[commandIndex++ % COMMANDS.length];
      const res = await call('POST', `/api/lab-attempts/${attempt.id}/commands`, {
        token,
        kind: 'command',
        body: { command, expectedRevision: revision, deviceId: 'R1' },
      });
      if (res.status === 200 || res.status === 201)
        revision = res.json?.data?.state?.revision ?? res.json?.data?.revision ?? revision;
      else if (res.status === 409) revision = res.json?.data?.revision ?? revision;
      nextCommand = Date.now() + 6000 + Math.random() * 9000;
    }
    if (pending) {
      const read = await call('GET', `/api/lab-attempts/${attempt.id}/ai/requests/${pending.id}`, {
        token,
        kind: 'ai-status',
        headers: aiHeaders,
      });
      const status = read.json?.data?.status;
      if (AI_TERMINAL.has(status)) {
        ai.finished.set(status, (ai.finished.get(status) || 0) + 1);
        if (status === 'COMPLETED') ai.latencies.push(Date.now() - pending.since);
        pending = null;
      }
    } else if (Date.now() >= nextAi) {
      nextAi = Date.now() + jitter(opts.aiEveryMs);
      const caps = await call('GET', `/api/lab-attempts/${attempt.id}/ai/capabilities`, {
        token,
        kind: 'ai-capabilities',
        headers: aiHeaders,
      });
      if (caps.status === 200) {
        ai.asked++;
        const c = caps.json.data;
        const ask = await call('POST', `/api/lab-attempts/${attempt.id}/ai/requests`, {
          token,
          kind: 'ai-ask',
          headers: aiHeaders,
          body: {
            contractVersion: CONTRACT,
            clientRequestId: randomUUID(),
            intent: 'EXPLAIN_CONCEPT',
            message: QUESTIONS[i % QUESTIONS.length],
            expectedRevision: revision,
            conversationEpoch: c.conversationEpoch,
            recoveryEpoch: c.recoveryEpoch,
          },
        });
        if (ask.status === 202) {
          ai.admitted++;
          pending = { id: ask.json.data.requestId, since: Date.now() };
        } else {
          const code = `${ask.status} ${ask.json?.error?.code || ask.json?.code || ask.layer}`;
          ai.refused.set(code, (ai.refused.get(code) || 0) + 1);
        }
      }
    }
    await delay(jitter(opts.pollMs));
  }
  agent.destroy();
  return { i, stage: 'done' };
}

// ---- resources -----------------------------------------------------------------------
const ticksPerSecond = 100; // USER_HZ on Linux
function procSample(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] || 0) / 1024;
    return { cpu: (Number(stat[11]) + Number(stat[12])) / ticksPerSecond, rssMb: rss };
  } catch {
    return null;
  }
}

async function sampler(stopAt) {
  const { Client } = require('pg');
  const db = new Client({ connectionString: stack.databaseUrl });
  await db.connect();
  try {
    while (Date.now() < stopAt) {
      const [activity, queue] = await Promise.all([
        db.query(`SELECT count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS lock_waits,
                         count(*) FILTER (WHERE state = 'active')::int AS active,
                         count(*)::int AS connections
                  FROM pg_stat_activity WHERE datname = current_database()`),
        db.query(`SELECT count(*) FILTER (WHERE status = 'QUEUED')::int AS queued,
                         count(*) FILTER (WHERE status = 'RUNNING')::int AS running,
                         coalesce(extract(epoch FROM now() - min(created_at)
                           FILTER (WHERE status = 'QUEUED')), 0)::float AS oldest_queued_s
                  FROM ai_requests`),
      ]);
      const procs = Object.fromEntries(
        Object.entries(stack.pids).map(([name, pid]) => [name, procSample(pid)])
      );
      resources.push({ at: Date.now(), ...activity.rows[0], ...queue.rows[0], procs });
      await delay(5000);
    }
  } finally {
    await db.end();
  }
}

// ---- summary -------------------------------------------------------------------------
const pct = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]);
};

function summarize(outcomes, startedAt, endedAt) {
  const byKind = {};
  for (const [key, n] of counts) {
    const [kind, status, layer] = key.split(' ');
    byKind[kind] ||= { total: 0, ok: 0, statuses: {} };
    byKind[kind].total += n;
    if (Number(status) >= 200 && Number(status) < 400) byKind[kind].ok += n;
    byKind[kind].statuses[`${status}/${layer}`] = n;
  }
  for (const [kind, values] of samples)
    Object.assign(byKind[kind], {
      p50: pct(values, 50),
      p95: pct(values, 95),
      p99: pct(values, 99),
    });
  const users = [...perUser.values()];
  const stages = {};
  for (const o of outcomes) {
    const key = o.stage === 'done' ? 'done' : `${o.stage} ${o.status}/${o.layer}`;
    stages[key] = (stages[key] || 0) + 1;
  }
  const cpuDelta = {};
  if (resources.length > 1) {
    const first = resources[0];
    const last = resources[resources.length - 1];
    const seconds = (last.at - first.at) / 1000;
    for (const name of Object.keys(last.procs)) {
      const a = first.procs[name];
      const b = last.procs[name];
      if (a && b)
        cpuDelta[name] = {
          cpuPct: Math.round(((b.cpu - a.cpu) / seconds) * 100),
          rssMb: Math.round(Math.max(...resources.map((r) => r.procs[name]?.rssMb || 0))),
        };
    }
  }
  const max = (field) => Math.max(0, ...resources.map((r) => r[field] ?? 0));
  return {
    options: { ...opts, base: undefined },
    policy: stack.policy,
    seconds: Math.round((endedAt - startedAt) / 1000),
    learners: { started: outcomes.length, stages },
    requestsPerSecond:
      Math.round(
        ([...counts.values()].reduce((a, b) => a + b, 0) / ((endedAt - startedAt) / 1000)) * 10
      ) / 10,
    byKind,
    learnersWithEdge429: users.filter((u) => u.edge429 > 0).length,
    learnersWithApp429: users.filter((u) => u.app429 > 0).length,
    ai: {
      asked: ai.asked,
      admitted: ai.admitted,
      refused: Object.fromEntries(ai.refused),
      finished: Object.fromEntries(ai.finished),
      p50: pct(ai.latencies, 50),
      p95: pct(ai.latencies, 95),
    },
    database: {
      maxLockWaits: max('lock_waits'),
      maxActive: max('active'),
      maxConnections: max('connections'),
      maxQueued: max('queued'),
      maxOldestQueuedSeconds: Math.round(max('oldest_queued_s')),
    },
    processes: cpuDelta,
    networkErrors: Object.fromEntries(errors),
  };
}

function printTable(summary) {
  const rows = Object.entries(summary.byKind).map(
    ([kind, k]) =>
      `| ${kind} | ${k.total} | ${k.ok} | ${
        Object.entries(k.statuses)
          .filter(([s]) => !/^2|^3/.test(s))
          .map(([s, n]) => `${s}:${n}`)
          .join(' ') || '-'
      } | ${k.p50 ?? '-'} | ${k.p95 ?? '-'} | ${k.p99 ?? '-'} |`
  );
  console.log(
    [
      `\n${summary.options.users} learners, ${summary.options.profile} address, ${summary.seconds}s, policy ${summary.policy}`,
      `learners: ${JSON.stringify(summary.learners.stages)}; ${summary.requestsPerSecond} req/s`,
      `learners with edge 429: ${summary.learnersWithEdge429}, with app 429: ${summary.learnersWithApp429}`,
      '| kind | sent | ok | refused (status/layer:n) | p50 ms | p95 ms | p99 ms |',
      '|---|---|---|---|---|---|---|',
      ...rows,
      `AI: ${JSON.stringify(summary.ai)}`,
      `DB: ${JSON.stringify(summary.database)}`,
      `processes: ${JSON.stringify(summary.processes)}`,
      `network errors: ${JSON.stringify(summary.networkErrors)}`,
    ].join('\n')
  );
}

// ---- one learner across both replicas -------------------------------------------------
// Sends commands to the two backends directly, alternating, faster than the per-user limit
// allows. With counters in each process the learner gets about twice the limit; with the
// shared store the total accepted stays at the limit.
async function checkReplicas() {
  const limit = 120;
  const agent = new http.Agent({ keepAlive: true });
  const who = {
    fullName: 'Học viên hai máy chủ',
    email: `ops04-replicas-${Date.now()}@example.invalid`,
    password: 'Ops04-Load-Password!',
  };
  const [a, b] = stack.backends;
  await request(agent, 'POST', `${a}/api/auth/register`, { body: who, kind: 'register', user: -1 });
  const login = await request(agent, 'POST', `${b}/api/auth/login`, {
    body: { email: who.email, password: who.password },
    kind: 'login',
    user: -1,
  });
  const token = login.json.accessToken;
  const start = await request(agent, 'POST', `${a}/api/lab-attempts/labs/${stack.labId}/start`, {
    token,
    kind: 'lab-start',
    user: -1,
  });
  const attemptId = start.json.data.id;
  const accepted = { [a]: 0, [b]: 0 };
  let limited = 0;
  for (let n = 0; n < limit * 2; n++) {
    const base = n % 2 ? b : a;
    const res = await request(
      agent,
      'GET',
      `${base}/api/lab-attempts/${attemptId}/completions?input=sh&deviceId=R1`,
      {
        token,
        kind: 'completions',
        user: -1,
      }
    );
    if (res.status === 200) accepted[base]++;
    else if (res.status === 429) limited++;
  }
  const total = accepted[a] + accepted[b];

  // The AI per-minute quota lives in PostgreSQL (BE-03); check it holds across replicas too.
  const policy = require('../../production-policy.example.json');
  const aiHeaders = { 'x-ai-contract-version': CONTRACT };
  const aiAdmitted = { [a]: 0, [b]: 0 };
  const aiRefused = {};
  for (let n = 0; n < policy.limits.userMinute * 3; n++) {
    const base = n % 2 ? b : a;
    const caps = await request(
      agent,
      'GET',
      `${base}/api/lab-attempts/${attemptId}/ai/capabilities`,
      {
        token,
        kind: 'ai-capabilities',
        user: -1,
        headers: aiHeaders,
      }
    );
    const c = caps.json.data;
    const ask = await request(agent, 'POST', `${base}/api/lab-attempts/${attemptId}/ai/requests`, {
      token,
      kind: 'ai-ask',
      user: -1,
      headers: aiHeaders,
      body: {
        contractVersion: CONTRACT,
        clientRequestId: randomUUID(),
        intent: 'EXPLAIN_CONCEPT',
        message: QUESTIONS[n % QUESTIONS.length],
        expectedRevision: start.json.data.state?.revision ?? 0,
        conversationEpoch: c.conversationEpoch,
        recoveryEpoch: c.recoveryEpoch,
      },
    });
    if (ask.status === 202) {
      aiAdmitted[base]++;
      // One question at a time per learner; wait for the answer so the next ask meets the
      // per-minute quota rather than the one-in-flight rule.
      for (let w = 0; w < 120; w++) {
        const read = await request(
          agent,
          'GET',
          `${base}/api/lab-attempts/${attemptId}/ai/requests/${ask.json.data.requestId}`,
          {
            token,
            kind: 'ai-status',
            user: -1,
            headers: aiHeaders,
          }
        );
        if (AI_TERMINAL.has(read.json?.data?.status)) break;
        await delay(500);
      }
    } else {
      const code = `${ask.status} ${ask.json?.error?.code || ask.json?.code || ask.layer}`;
      aiRefused[code] = (aiRefused[code] || 0) + 1;
    }
  }
  const aiTotal = aiAdmitted[a] + aiAdmitted[b];
  const result = {
    cli: { limit, sent: limit * 2, acceptedPerReplica: accepted, total, limited },
    ai: {
      userMinute: policy.limits.userMinute,
      sent: policy.limits.userMinute * 3,
      admittedPerReplica: aiAdmitted,
      total: aiTotal,
      refused: aiRefused,
    },
  };
  console.log(JSON.stringify(result));
  agent.destroy();
  if (total > limit) {
    console.error(`one learner got ${total} > ${limit} CLI calls through two replicas`);
    process.exitCode = 1;
  }
  if (aiTotal > policy.limits.userMinute) {
    console.error(`one learner got ${aiTotal} AI questions through two replicas in a minute`);
    process.exitCode = 1;
  }
  return result;
}

async function main() {
  if (args.check === 'replicas') {
    const result = await checkReplicas();
    if (args.out) fs.writeFileSync(args.out, JSON.stringify(result, null, 2));
    return;
  }
  const startedAt = Date.now();
  const stopAt = startedAt + opts.rampMs + opts.duration;
  const sampling = sampler(stopAt).catch((error) => console.error(`sampler: ${error.message}`));
  const learners = [];
  for (let i = 0; i < opts.users; i++) {
    learners.push(
      learner(i, stopAt).catch((error) => ({ i, stage: 'crash', status: error.message }))
    );
    await delay(opts.rampMs / opts.users);
  }
  const outcomes = await Promise.all(learners);
  await sampling;
  const summary = summarize(outcomes, startedAt, Date.now());
  printTable(summary);
  if (args.out) fs.writeFileSync(args.out, JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
