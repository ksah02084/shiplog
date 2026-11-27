import { defineConfig, devices } from '@playwright/test';

// End-to-end smoke suite (ROADMAP Task 10). It runs against a production build served on its own
// port and the `shiplog_test` database, seeded with the demo dataset. No external network:
// nothing here talks to GitHub, and the web app never does.

const PORT = 3100;
const LOCAL_TEST_DATABASE_URL = 'postgres://shiplog:shiplog@localhost:5432/shiplog_test';
const databaseUrl = process.env.TEST_DATABASE_URL ?? LOCAL_TEST_DATABASE_URL;
// The helpers in e2e/ open the same database through @shiplog/db/testing.
process.env.TEST_DATABASE_URL = databaseUrl;
const isCi = process.env.CI === 'true';

export default defineConfig({
  testDir: './e2e',
  // Tests share one database and one server.
  workers: 1,
  fullyParallel: false,
  retries: isCi ? 1 : 0,
  reporter: isCi ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /seed\.setup\.ts/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testIgnore: /seed\.setup\.ts/,
    },
  ],
  webServer: {
    // Run `pnpm build` first (`pnpm test:e2e` does).
    command: `pnpm exec next start --port ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      DATABASE_URL: databaseUrl,
      APP_BASE_URL: `http://localhost:${PORT}`,
      LOG_LEVEL: 'warn',
      NODE_ENV: 'production',
    },
  },
});
