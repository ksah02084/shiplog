import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeDb, type Db } from '@shiplog/db';
import { setupTestDb } from '@shiplog/db/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';

// ARCHITECTURE §13: SIGTERM stops the worker within the grace period (30 s + 5 s, ROADMAP Task 7).
const EXIT_DEADLINE_MS = 35_000;

let db: Db;
let dataDir: string;

beforeAll(async () => {
  db = await setupTestDb();
  dataDir = await mkdtemp(join(tmpdir(), 'shiplog-main-'));
});
afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true });
  await closeDb(db);
});

function waitFor(child: ChildProcess, output: () => string, text: string, ms: number) {
  return new Promise<void>((resolveWait, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${text}" in output:\n${output()}`)), ms);
    const check = () => {
      if (output().includes(text)) {
        clearTimeout(timer);
        resolveWait();
      }
    };
    child.stdout?.on('data', check);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(`worker exited early:\n${output()}`));
    });
    check();
  });
}

test.each(['SIGTERM', 'SIGINT'] as const)(
  'the worker process boots and exits cleanly on %s within the grace period',
  async (signal) => {
    const tsx = resolve(import.meta.dirname, '../node_modules/.bin/tsx');
    const child = spawn(tsx, ['src/main.ts'], {
      cwd: resolve(import.meta.dirname, '..'),
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.TEST_DATABASE_URL,
        REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379',
        GITHUB_TOKEN: 'ghp_notARealTokenJustForBootTesting',
        EMAIL_HMAC_KEY: 'worker-main-test-key-worker-main-test',
        DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
    });
    const exited = new Promise<number | null>((resolveExit) => child.once('exit', resolveExit));

    try {
      await waitFor(child, () => out, 'worker started', 20_000);
      const stoppedAt = Date.now();
      child.kill(signal);
      const code = await Promise.race([
        exited,
        new Promise<'timeout'>((resolveTimeout) =>
          setTimeout(() => resolveTimeout('timeout'), EXIT_DEADLINE_MS),
        ),
      ]);
      expect(code, out).toBe(0);
      expect(Date.now() - stoppedAt).toBeLessThan(EXIT_DEADLINE_MS);
      expect(out).toContain('shutting down');
      expect(out).toContain('worker stopped');
    } finally {
      child.kill('SIGKILL');
    }
  },
  60_000,
);
