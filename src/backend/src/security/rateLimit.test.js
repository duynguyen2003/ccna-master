// OPS-04: request limits are counted once across backend replicas, and a classroom behind one
// address is not treated as one person at log-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { PostgresRateLimitStore, digest } = require('../middleware/rateLimitStore');

test('store keys never hold an email address', () => {
  const store = new PostgresRateLimitStore({ prefix: 'login-account', db: () => null });
  assert.equal(store.rowKey('42'), 'login-account:42');
  const key = store.rowKey('127.0.0.1|hoc.vien@example.com');
  assert.ok(key.startsWith('login-account:'));
  assert.ok(!key.includes('@') && !key.includes('hoc.vien'));
  assert.equal(key, `login-account:${digest('127.0.0.1|hoc.vien@example.com')}`);
  assert.ok(key.length <= 160);
});

test('a limiter without a prefix is refused, so two limiters never share counters', () => {
  assert.throws(() => new PostgresRateLimitStore({}), /prefix/);
});

function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  return new Promise((resolve) => server.once('listening', () => resolve(server)));
}

function post(server, path, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}

test(
  'two replicas share one window per user; classmates on one address log in separately',
  { skip: process.env.CORE_INTEGRATION !== '1', timeout: 30000 },
  async () => {
    assert.match(new URL(process.env.DATABASE_URL).pathname, /_test$/);
    const { getPrisma, disconnectDatabase } = require('../config/database');
    const prefix = `ops04-test-${process.pid}-${Date.now()}`;
    // Each "replica" builds its own limiter and store object, as two processes would.
    const replica = () => {
      const app = express();
      app.use(express.json());
      app.post(
        '/command',
        rateLimit({
          store: new PostgresRateLimitStore({ prefix: `${prefix}-cli` }),
          keyGenerator: (req) => String(req.body.userId),
          windowMs: 60 * 1000,
          limit: 5,
          passOnStoreError: false,
        }),
        (req, res) => res.json({ ok: true })
      );
      app.post(
        '/login',
        rateLimit({
          store: new PostgresRateLimitStore({ prefix: `${prefix}-login` }),
          keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${req.body.email}`,
          windowMs: 60 * 1000,
          limit: 2,
          passOnStoreError: false,
        }),
        (req, res) => res.json({ ok: true })
      );
      return listen(app);
    };
    const servers = [await replica(), await replica()];
    try {
      const statuses = [];
      for (let n = 0; n < 10; n++)
        statuses.push(await post(servers[n % 2], '/command', { userId: 7 }));
      assert.equal(statuses.filter((s) => s === 200).length, 5, statuses.join(','));
      assert.equal(statuses.filter((s) => s === 429).length, 5);
      // Another learner keeps their own window.
      assert.equal(await post(servers[0], '/command', { userId: 8 }), 200);

      // Thirty classmates from 127.0.0.1 each log in; none is refused because of the others.
      for (let n = 0; n < 30; n++)
        assert.equal(
          await post(servers[n % 2], '/login', { email: `hv${n}@example.invalid` }),
          200
        );
      // One account guessed repeatedly is still held after its own limit.
      const guesses = [];
      for (let n = 0; n < 4; n++)
        guesses.push(await post(servers[n % 2], '/login', { email: 'target@example.invalid' }));
      assert.deepEqual(guesses, [200, 200, 429, 429]);
    } finally {
      await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
      await getPrisma().$executeRaw`DELETE FROM rate_limit_counters WHERE key LIKE ${`${prefix}%`}`;
      await disconnectDatabase();
    }
  }
);
