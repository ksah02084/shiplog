import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Fixed time zone so date math does not depend on the developer's shell (CONVENTIONS §11).
process.env.TZ = 'UTC';

// Database integration tests use a dedicated `*_test` database (docker-compose.yml creates
// `shiplog_test`; CI sets the same URL). DATABASE_URL is never read, so a shell-exported
// development URL cannot be hit by tests.
const LOCAL_TEST_DATABASE_URL = 'postgres://shiplog:shiplog@localhost:5432/shiplog_test';
// biome-ignore lint/suspicious/noUndeclaredEnvVars: vitest runs outside Turborepo
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? LOCAL_TEST_DATABASE_URL;

// Worker integration tests use Redis (the compose and CI service on localhost) with a unique
// queue prefix per test file.
// biome-ignore lint/suspicious/noUndeclaredEnvVars: vitest runs outside Turborepo
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379';

// CI runs the long equivalence suite in its own job and skips it in the other one.
// biome-ignore lint/suspicious/noUndeclaredEnvVars: vitest runs outside Turborepo
const SKIP_EQUIVALENCE = process.env.SHIPLOG_SKIP_EQUIVALENCE === '1';

const resolve = {
  alias: { 'server-only': fileURLToPath(new URL('./vitest.server-only.ts', import.meta.url)) },
};

export default defineConfig({
  test: {
    // Gate: packages/core must keep >= 90% line coverage (CONVENTIONS §11). Enforced by
    // `pnpm test:coverage`, which also runs in CI.
    coverage: {
      provider: 'v8',
      include: ['packages/core/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/index.ts', '**/*.d.ts'],
      reporter: ['text-summary', 'text'],
      thresholds: { lines: 90 },
    },
    projects: [
      {
        resolve,
        test: {
          name: 'unit',
          setupFiles: ['./vitest.setup.ts'],
          include: ['{apps,packages}/*/{app,components,lib,src}/**/*.test.{ts,tsx}'],
          exclude: ['**/*.int.test.ts', '**/node_modules/**'],
        },
      },
      {
        resolve,
        test: {
          name: 'integration',
          setupFiles: ['./vitest.setup.ts'],
          include: ['{apps,packages}/*/{app,lib,src,test}/**/*.int.test.ts'],
          exclude: [
            '**/node_modules/**',
            ...(SKIP_EQUIVALENCE ? ['**/equivalence.int.test.ts'] : []),
          ],
          env: { TEST_DATABASE_URL, TEST_REDIS_URL },
          hookTimeout: 60_000,
          // Fixture repos spawn many git processes; allow slow CI runners.
          testTimeout: 30_000,
          // Integration tests share one database; run files one at a time.
          fileParallelism: false,
        },
      },
    ],
  },
});
