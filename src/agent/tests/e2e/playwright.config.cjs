// QA-02 browser E2E. Start: pnpm test:e2e (needs PostgreSQL on 127.0.0.1, the Python venv,
// a frontend build and `pnpm exec playwright install chromium`).
const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: /.*\.spec\.cjs$/,
  // One stack and one shared database: run serially, never retry (auth rate limits apply).
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 120000,
  expect: { timeout: 15000 },
  reporter: [['list'], ['html', { outputFolder: '../../../../.tmp/qa02-report', open: 'never' }]],
  outputDir: '../../../../.tmp/qa02-results',
  use: {
    baseURL: 'http://localhost:3000',
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    { name: 'api', testMatch: /api\.spec\.cjs$/ },
    {
      name: 'desktop-chromium',
      testMatch: /journey\.spec\.cjs$/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'iphone-webkit',
      testMatch: /mobile\.spec\.cjs$/,
      use: { ...devices['iPhone 14'] },
    },
  ],
  webServer: {
    command: 'node src/agent/tests/e2e/stack.cjs',
    cwd: '../../../..',
    url: 'http://127.0.0.1:5099/health',
    timeout: 180000,
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
