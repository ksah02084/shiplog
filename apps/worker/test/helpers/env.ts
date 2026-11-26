import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWorkerConfig } from '@shiplog/config';
import type { Clock, Logger } from '@shiplog/core';
import type { Db } from '@shiplog/db';
import { createGitRunner } from '@shiplog/git';
import { type FixtureRepo, type GitHttpServer, startGitHttpServer } from '@shiplog/git/testing';
import type { GithubApi } from '@shiplog/github';
import { createSilentLogger } from '@shiplog/github/testing';
import type { LlmProvider } from '@shiplog/llm';
import { Redis } from 'ioredis';
import type { WorkerDeps } from '../../src/deps';

export const TOKEN = 'ghp_workerIntegrationToken0123456789';
export const FIXED_NOW = new Date('2026-03-01T12:00:00.000Z');
export const fixedClock: Clock = { now: () => FIXED_NOW };
export const systemClock: Clock = { now: () => new Date() };

export interface TestEnv {
  deps: WorkerDeps;
  dataDir: string;
  /** Publishes a fixture as `acme/widgets` (or `owner/name`) on the local git server. */
  serve(repo: FixtureRepo, owner?: string, name?: string): Promise<void>;
  close(): Promise<void>;
}

export interface TestEnvOptions {
  db: Db;
  github: GithubApi;
  clock?: Clock;
  /** The summary provider; none by default (summaries are skipped). */
  llm?: LlmProvider | null;
  /** Replaces the silent logger, e.g. to capture what the worker logs. */
  logger?: Logger;
  /** Extra environment for `loadWorkerConfig`, e.g. `{ MAX_COMMITS: '2' }`. */
  config?: Record<string, string>;
}

/**
 * Deps for pipeline tests: the test database, a fake GitHub API, and a real git runner talking to
 * a local `git http-backend` that demands the token (so the token path is exercised too).
 */
export async function createTestEnv(opts: TestEnvOptions): Promise<TestEnv> {
  const root = await mkdtemp(join(tmpdir(), 'shiplog-worker-'));
  const dataDir = join(root, 'data');
  const served = join(root, 'served');
  const server: GitHttpServer = await startGitHttpServer(served, TOKEN);
  const config = loadWorkerConfig({
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    REDIS_URL: 'redis://localhost:6379',
    GITHUB_TOKEN: TOKEN,
    EMAIL_HMAC_KEY: 'worker-test-hmac-key-worker-test-hmac',
    DATA_DIR: dataDir,
    ...opts.config,
  });
  const deps: WorkerDeps = {
    db: opts.db,
    git: createGitRunner({
      token: TOKEN,
      timeoutMs: 60_000,
      env: process.env,
      protocols: ['http'],
      authScope: server.baseUrl,
    }),
    github: opts.github,
    llm: opts.llm ?? null,
    logger: opts.logger ?? createSilentLogger(),
    clock: opts.clock ?? fixedClock,
    config,
    cloneUrlFor: (repo) =>
      `${server.baseUrl}${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}.git`,
  };
  return {
    deps,
    dataDir,
    async serve(repo, owner = 'acme', name = 'widgets') {
      const target = join(served, owner, `${name}.git`);
      await rm(target, { recursive: true, force: true });
      await repo.git(['clone', '--bare', '--quiet', repo.dir, target]);
    },
    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

export interface TestRedis {
  redis: Redis;
  /** Unique per test file so concurrent suites never share keys. */
  prefix: string;
  cleanup(): Promise<void>;
}

export function createTestRedis(): TestRedis {
  const url = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379';
  const redis = new Redis(url, { maxRetriesPerRequest: null });
  const prefix = `shiplog-test-${randomUUID()}`;
  return {
    redis,
    prefix,
    async cleanup() {
      const keys = await redis.keys(`${prefix}:*`);
      if (keys.length > 0) await redis.del(...keys);
      await redis.quit();
    },
  };
}

/** Polls until `read` returns a value other than `undefined`, or fails after `timeoutMs`. */
export async function waitFor<T>(
  read: () => Promise<T | undefined>,
  what: string,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
