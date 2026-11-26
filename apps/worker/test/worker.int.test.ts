import { setTimeout as sleep } from 'node:timers/promises';
import { AppError } from '@shiplog/core';
import { closeDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import * as schema from '@shiplog/db/schema';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { getRunRecord } from '@shiplog/db/worker';
import type { FixtureRepo } from '@shiplog/git/testing';
import { createFakeGithubApi } from '@shiplog/github/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createWorkerApp, type WorkerApp } from '../src/app';
import type { WorkerDeps } from '../src/deps';
import { createPipelineQueue } from '../src/queue';
import { acmeGithubData, buildAcme } from './helpers/acme';
import {
  createTestEnv,
  createTestRedis,
  systemClock,
  type TestEnv,
  type TestRedis,
  waitFor,
} from './helpers/env';
import { type GithubCall, wrapGithub } from './helpers/faults';

// The real worker wiring: dispatcher, BullMQ queue and processor over real Postgres and Redis,
// with a fixture repository served over git http and a fake GitHub API.

let db: Db;
let repo: FixtureRepo;
let env: TestEnv;
let redis: TestRedis;
const apps: WorkerApp[] = [];

beforeAll(async () => {
  db = await setupTestDb();
  repo = await buildAcme();
});
beforeEach(async () => {
  await resetDb(db);
  redis = createTestRedis();
});
afterEach(async () => {
  for (const app of apps.splice(0)) await app.stop();
  await env?.close();
  await redis.cleanup();
});
afterAll(async () => {
  await repo.dispose();
  await closeDb(db);
});

type Before = (
  call: GithubCall,
  opts: { signal?: AbortSignal } | undefined,
) => Promise<void> | void;

async function setup(before?: Before): Promise<WorkerDeps> {
  const github = wrapGithub(createFakeGithubApi(acmeGithubData(repo)), { before });
  env = await createTestEnv({ db, github, clock: systemClock });
  await env.serve(repo);
  return env.deps;
}

function newApp(deps: WorkerDeps, over: { staleMs?: number } = {}): WorkerApp {
  const app = createWorkerApp(deps, {
    redis: redis.redis,
    queuePrefix: redis.prefix,
    backoff: { defaultMs: 50, unavailableMs: 50 },
    dispatcher: { intervalMs: 100, staleMs: over.staleMs },
  });
  apps.push(app);
  return app;
}

async function request(): Promise<string> {
  const { runId } = await requestAnalysis(db, {
    owner: 'Acme',
    name: 'Widgets',
    now: new Date(),
    cooldownMinutes: 0,
    maxActiveRuns: 20,
  });
  return runId;
}

const finished = (runId: string) => async () => {
  const run = await getRunRecord(db, runId);
  return run && !['queued', 'running'].includes(run.status) ? run : undefined;
};

describe('worker pipeline over Postgres and Redis', () => {
  test('a requested run is dispatched, runs every stage and goes live', async () => {
    const deps = await setup();
    const app = newApp(deps);
    app.start();
    const runId = await request();

    const run = await waitFor(finished(runId), 'run to finish');
    expect(run).toMatchObject({ status: 'ready', stage: null, errorCode: null });
    expect(run?.warnings.map((w) => w.code)).toEqual(['summaries_disabled']);
    expect(Object.values(run.stages).map((s) => s.status)).toEqual(
      expect.arrayContaining(['done', 'skipped']),
    );
    expect(Object.keys(run.stages)).toHaveLength(7);
    const [row] = await db.select().from(schema.repos);
    expect(row).toMatchObject({ currentRunId: runId, lastAnalyzedSha: repo.sha('revert') });
    expect(await db.$count(schema.commits)).toBe(9);
    expect(await db.$count(schema.pullRequests)).toBe(4);
    expect(await db.$count(schema.personAliases)).toBeGreaterThan(0);
    // The queue holds nothing once the run is done.
    const counts = await app.queue.bull.getJobCounts('waiting', 'active', 'delayed', 'failed');
    expect(counts).toEqual({ waiting: 0, active: 0, delayed: 0, failed: 0 });
  });

  test('a rate limit delays the job until retryAt, shows the wait, then resumes', async () => {
    let limited = false;
    // Computed when the limit is hit, so no timing assumption about test startup.
    let retryAt = new Date(0);
    const deps = await setup((call) => {
      if (call.operation === 'PullRequestsPage' && !limited) {
        limited = true;
        retryAt = new Date(Date.now() + 2500);
        throw new AppError('GITHUB_RATE_LIMITED', 'budget low', { retryAt });
      }
    });
    const app = newApp(deps);
    app.start();
    const runId = await request();

    const waiting = await waitFor(async () => {
      const run = await getRunRecord(db, runId);
      return run?.waitingUntil ? run : undefined;
    }, 'rate limit wait');
    expect(waiting.waitingUntil).toEqual(retryAt);
    expect(waiting.stage).toBe('fetching_github');
    expect(waiting.status).toBe('running');
    await waitFor(
      async () => ((await app.queue.bull.getDelayedCount()) === 1 ? true : undefined),
      'delayed job',
    );

    const run = await waitFor(finished(runId), 'run to finish after the delay');
    expect(run).toMatchObject({ status: 'ready', waitingUntil: null });
    expect(Date.now()).toBeGreaterThanOrEqual(retryAt.getTime());
    // A rate-limit delay is not a failed attempt.
    expect(run.stages.fetching_github?.attempts).toBe(2);
  });

  test('a transient failure is retried by the queue with backoff', async () => {
    let failures = 0;
    const deps = await setup((call) => {
      if (call.operation === 'PrDetails' && failures < 2) {
        failures += 1;
        throw new AppError('GITHUB_UNAVAILABLE', 'injected outage');
      }
    });
    const app = newApp(deps);
    app.start();
    const runId = await request();

    const run = await waitFor(finished(runId), 'run to finish');
    expect(run.status).toBe('ready');
    expect(run.stages.fetching_github?.attempts).toBe(3);
    expect(await db.$count(schema.prFiles)).toBe(2);
  });

  test('a non-retryable error fails the run once, without retries', async () => {
    let calls = 0;
    const deps = await setup((call) => {
      if (call.operation === 'PullRequestsPage') {
        calls += 1;
        throw new AppError('GITHUB_AUTH', 'rejected');
      }
    });
    const app = newApp(deps);
    app.start();
    const runId = await request();

    const run = await waitFor(finished(runId), 'run to fail');
    expect(run).toMatchObject({ status: 'failed', errorCode: 'GITHUB_AUTH' });
    expect(calls).toBe(1);
    const [row] = await db.select().from(schema.repos);
    expect(row?.currentRunId).toBeNull();
  });

  test('after Redis is flushed, the dispatcher re-enqueues the stuck run and it completes', async () => {
    const deps = await setup();
    const app = newApp(deps, { staleMs: 400 });
    const runId = await request();
    // Claimed and enqueued, but nothing is processing yet.
    await app.dispatcher.tick();
    expect(await getRunRecord(db, runId)).toMatchObject({ status: 'running', stage: 'cloning' });
    expect(await app.queue.bull.getWaitingCount()).toBe(1);

    await app.queue.bull.obliterate({ force: true });
    expect(await app.queue.bull.getWaitingCount()).toBe(0);
    await sleep(500);
    app.start();

    const run = await waitFor(finished(runId), 'recovered run to finish');
    expect(run.status).toBe('ready');
  });

  test('after Redis loses every key during fetching_github, the run is recovered and completes', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const inStage = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const deps = await setup(async (call) => {
      if (call.operation !== 'PullRequestsPage' || call.index > 0) return;
      entered();
      await gate;
      throw new AppError('GITHUB_UNAVAILABLE', 'injected outage');
    });
    const app = newApp(deps, { staleMs: 400 });
    app.start();
    const runId = await request();
    await inStage;
    expect(await getRunRecord(db, runId)).toMatchObject({ stage: 'fetching_github' });

    // Redis forgets everything, including the job that is running.
    const keys = await redis.redis.keys(`${redis.prefix}:*`);
    expect(keys.length).toBeGreaterThan(0);
    await redis.redis.del(...keys);
    release();

    const run = await waitFor(finished(runId), 'recovered run to finish');
    expect(run.status).toBe('ready');
    expect(run.stages.fetching_github?.attempts).toBeGreaterThanOrEqual(2);
    expect(await db.$count(schema.pullRequests)).toBe(4);
  });

  test('shutdown mid-stage stops promptly, keeps the stage running, and a restart resumes it', async () => {
    let entered: () => void = () => undefined;
    const inStage = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const first = await setup(async (call, opts) => {
      if (call.operation !== 'PullRequestsPage') return;
      entered();
      // Hangs until the stage is aborted, like a long request.
      await new Promise<never>((_, reject) => {
        opts?.signal?.addEventListener('abort', () =>
          reject(new AppError('ABORTED', 'github request aborted')),
        );
      });
    });
    const app1 = newApp(first);
    app1.start();
    const runId = await request();
    await inStage;

    const started = Date.now();
    await app1.stop();
    expect(Date.now() - started).toBeLessThan(10_000);

    const interrupted = await getRunRecord(db, runId);
    expect(interrupted).toMatchObject({
      status: 'running',
      stage: 'fetching_github',
      errorCode: null,
    });
    expect(interrupted?.stages.fetching_github).toMatchObject({ status: 'running', attempts: 1 });
    const probe = createPipelineQueue(redis.redis, { prefix: redis.prefix });
    expect(await probe.isLive({ runId, stage: 'fetching_github' })).toBe(true);
    await probe.close();

    // A new process: same Postgres and Redis, no fault.
    const second = {
      ...first,
      github: createFakeGithubApi(acmeGithubData(repo)),
    };
    const app2 = newApp(second);
    app2.start();
    const run = await waitFor(finished(runId), 'resumed run to finish');
    expect(run.status).toBe('ready');
    expect(run.stages.fetching_github?.attempts).toBe(2);
  });
});
