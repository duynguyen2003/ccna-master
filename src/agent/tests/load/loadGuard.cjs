// OPS-04 load test only. Loaded with `node -r` before each backend and worker of the load
// stack. It refuses any database other than the local throwaway one and, like the QA-02
// guard, drops the local live-Gemini ledger: the vendor is the fake inside run_service.py.
// The AI runtime only runs locally on ai_lab_be01_fresh_<hex>; "10ad" reads as "load".
const LOAD_DATABASE = /^\/ai_lab_be01_fresh_10ad$/;

function assertLoadDatabase(env = process.env) {
  let url;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    throw new Error('OPS-04 load test needs DATABASE_URL');
  }
  if (url.hostname !== '127.0.0.1' || !LOAD_DATABASE.test(url.pathname))
    throw new Error('OPS-04 load test only runs on 127.0.0.1/ai_lab_be01_fresh_10ad');
  if (env.NODE_ENV === 'production') throw new Error('OPS-04 load test never runs in production');
  return url;
}

if (process.env.OPS04_LOAD_STACK === '1') {
  assertLoadDatabase();
  const workerConfig = require('../../node/workerConfig');
  const original = workerConfig.runtimeConfig;
  workerConfig.runtimeConfig = (env) => {
    const config = original(env);
    delete config.providers['local-gemini-v1'].localLedgerFile;
    return config;
  };
}

module.exports = { assertLoadDatabase };
