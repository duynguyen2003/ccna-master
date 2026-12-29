// OPS-04: an express-rate-limit store kept in PostgreSQL, so every backend replica counts
// the same learner against one window. The default MemoryStore keeps a counter per process,
// which lets one user send twice the limit when two replicas take turns serving them.
//
// One row per key and fixed window. The upsert decides inside one statement whether the
// window has ended, so concurrent requests on different replicas cannot both start a new one.
const { createHash } = require('node:crypto');

const CLEANUP_EVERY = 500;

function defaultDb() {
  return require('../config/database').getPrisma();
}

class PostgresRateLimitStore {
  constructor({ prefix, db = defaultDb } = {}) {
    if (!prefix) throw new Error('PostgresRateLimitStore needs a prefix per limiter');
    this.prefix = `${prefix}:`;
    this.db = db;
    this.localKeys = false;
    this.windowMs = 60 * 1000;
    this.calls = 0;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  // Keys can hold an address and an account; store a digest so the table never holds email.
  rowKey(key) {
    const raw = String(key);
    return this.prefix + (raw.length <= 64 && /^[\w.:-]+$/.test(raw) ? raw : digest(raw));
  }

  async increment(key) {
    const db = this.db();
    const rows = await db.$queryRaw`
      INSERT INTO rate_limit_counters (key, hits, reset_at)
      VALUES (${this.rowKey(key)}, 1, now() + make_interval(secs => ${this.windowMs / 1000}::double precision))
      ON CONFLICT (key) DO UPDATE SET
        hits = CASE WHEN rate_limit_counters.reset_at <= now() THEN 1
                    ELSE rate_limit_counters.hits + 1 END,
        reset_at = CASE WHEN rate_limit_counters.reset_at <= now() THEN EXCLUDED.reset_at
                        ELSE rate_limit_counters.reset_at END
      RETURNING hits, (extract(epoch FROM reset_at) * 1000)::bigint::text AS "resetMs"`;
    this.calls += 1;
    if (this.calls % CLEANUP_EVERY === 0) void this.cleanup().catch(() => {});
    const [row] = rows;
    return { totalHits: Number(row.hits), resetTime: new Date(Number(row.resetMs)) };
  }

  async get(key) {
    const rows = await this.db().$queryRaw`
      SELECT hits, (extract(epoch FROM reset_at) * 1000)::bigint::text AS "resetMs"
      FROM rate_limit_counters WHERE key = ${this.rowKey(key)} AND reset_at > now()`;
    if (!rows.length) return undefined;
    return { totalHits: Number(rows[0].hits), resetTime: new Date(Number(rows[0].resetMs)) };
  }

  async decrement(key) {
    await this.db().$executeRaw`
      UPDATE rate_limit_counters SET hits = greatest(hits - 1, 0)
      WHERE key = ${this.rowKey(key)} AND reset_at > now()`;
  }

  async resetKey(key) {
    await this.db().$executeRaw`DELETE FROM rate_limit_counters WHERE key = ${this.rowKey(key)}`;
  }

  // Old windows are only clutter: a row whose window ended is restarted by the next hit.
  async cleanup() {
    await this.db().$executeRaw`
      DELETE FROM rate_limit_counters WHERE reset_at < now() - interval '1 hour'`;
  }
}

function digest(value) {
  return createHash('sha256').update(value).digest('base64url').slice(0, 43);
}

module.exports = { PostgresRateLimitStore, digest };
