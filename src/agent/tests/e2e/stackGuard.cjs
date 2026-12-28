// QA-02 E2E only. Loaded with `node -r` before the real backend so every process of the
// E2E stack uses the same runtime config without the local live-Gemini ledger: the vendor
// is the fake inside run_service.py, so the ledger that protects real spend is not involved.
const E2E_DATABASE = /^\/ai_lab_be01_fresh_e2e$/;

function assertE2eDatabase(env = process.env) {
  let url;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    throw new Error('QA-02 E2E needs DATABASE_URL');
  }
  if (url.hostname !== '127.0.0.1' || !E2E_DATABASE.test(url.pathname))
    throw new Error('QA-02 E2E only runs on 127.0.0.1/ai_lab_be01_fresh_e2e');
  if (env.NODE_ENV === 'production') throw new Error('QA-02 E2E never runs in production');
  return url;
}

if (process.env.QA02_E2E_STACK === '1') {
  assertE2eDatabase();
  const workerConfig = require('../../node/workerConfig');
  const original = workerConfig.runtimeConfig;
  workerConfig.runtimeConfig = (env) => {
    const config = original(env);
    delete config.providers['local-gemini-v1'].localLedgerFile;
    return config;
  };
}

module.exports = { assertE2eDatabase };
