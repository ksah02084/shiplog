// The scheduled refresh (ROADMAP Task 16, ARCHITECTURE §6, §12): which repositories it requests a
// refresh for, and that it goes through `requestAnalysis` so cooldown and capacity apply.

import { loadWorkerConfig } from '@shiplog/config';
import { closeDb, type Db } from '@shiplog/db';
import * as schema from '@shiplog/db/schema';
import {
  buildRepo,
  buildRepoName,
  buildRun,
  fakeSha,
  resetDb,
  setupTestDb,
} from '@shiplog/db/testing';
import { createSilentLogger } from '@shiplog/github/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { WorkerDeps } from '../src/deps';
import {
  createScheduledRefresh,
  MAX_REQUESTS_PER_PASS,
  refreshDueRepos,
  schedulerCapacity,
} from '../src/maintenance/scheduled-refresh';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await closeDb(db);
});
beforeEach(() => resetDb(db));

const NOW = new Date('2026-06-10T12:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

function deps(
  env: Record<string, string> = {},
): Pick<WorkerDeps, 'db' | 'clock' | 'config' | 'logger'> {
  return {
    db,
    clock: { now: () => NOW },
    logger: createSilentLogger(),
    config: loadWorkerConfig({
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      REDIS_URL: 'redis://localhost:6379',
      GITHUB_TOKEN: 'ghp_scheduledRefreshToken0123456789',
      EMAIL_HMAC_KEY: 'worker-test-hmac-key-worker-test-hmac',
      REFRESH_INTERVAL_HOURS: '6',
      REFRESH_COOLDOWN_MINUTES: '60',
      ...env,
    }),
  };
}

/** A repository whose live run finished `age` hours ago. */
async function repoWithLiveRun(
  name: string,
  age: number,
  over: Partial<typeof schema.repos.$inferInsert> = {},
): Promise<{ repoId: number; runId: string }> {
  const [repo] = await db
    .insert(schema.repos)
    .values(buildRepo({ owner: 'acme', name, lastAnalyzedSha: fakeSha(1), ...over }))
    .returning();
  const repoId = repo?.id ?? 0;
  await db
    .insert(schema.repoNames)
    .values(buildRepoName({ repoId, ownerLower: 'acme', nameLower: name }));
  const [run] = await db
    .insert(schema.runs)
    .values(
      buildRun({
        repoId,
        requestedOwner: 'acme',
        requestedName: name,
        requestedKey: `acme/${name}`,
        status: 'ready',
        createdAt: hoursAgo(age + 0.1),
        finishedAt: hoursAgo(age),
      }),
    )
    .returning();
  const runId = run?.id ?? '';
  await db.update(schema.repos).set({ currentRunId: runId }).where(eq(schema.repos.id, repoId));
  return { repoId, runId };
}

const queued = () =>
  db
    .select()
    .from(schema.runs)
    .where(eq(schema.runs.status, 'queued'))
    .orderBy(schema.runs.requestedKey);

describe('refreshDueRepos', () => {
  test('requests an incremental run for repositories older than the interval, and only those', async () => {
    const old = await repoWithLiveRun('old', 7);
    await repoWithLiveRun('fresh', 2);

    const pass = await refreshDueRepos(deps());

    expect(pass).toEqual({ requested: 1, skipped: 0, capacityReached: false });
    const rows = await queued();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      requestedKey: 'acme/old',
      kind: 'incremental',
      baseRunId: old.runId,
    });
  });

  test('a repository with an active run, or whose refresh was requested recently, is left alone', async () => {
    const busy = await repoWithLiveRun('busy', 20);
    await db.insert(schema.runs).values(
      buildRun({
        repoId: busy.repoId,
        requestedKey: 'acme/busy',
        status: 'running',
        createdAt: hoursAgo(1),
      }),
    );
    // A refresh that failed an hour ago is retried after the interval, not on every pass.
    const failing = await repoWithLiveRun('failing', 20);
    await db.insert(schema.runs).values(
      buildRun({
        repoId: failing.repoId,
        requestedKey: 'acme/failing',
        status: 'failed',
        createdAt: hoursAgo(1),
        finishedAt: hoursAgo(1),
      }),
    );

    expect(await refreshDueRepos(deps())).toEqual({
      requested: 0,
      skipped: 0,
      capacityReached: false,
    });
    expect(await queued()).toHaveLength(0);
  });

  test('is disabled by an interval of 0', async () => {
    await repoWithLiveRun('old', 100);
    expect(await refreshDueRepos(deps({ REFRESH_INTERVAL_HOURS: '0' }))).toEqual({
      requested: 0,
      skipped: 0,
      capacityReached: false,
    });
    expect(await queued()).toHaveLength(0);
  });

  test('leaves half of MAX_ACTIVE_RUNS free: it stops at ceil(max / 2) active runs, oldest repositories first', async () => {
    await repoWithLiveRun('a', 30);
    await repoWithLiveRun('b', 20);
    await repoWithLiveRun('c', 10);

    // 4 / 2 = 2 runs may be active because of the scheduler.
    const pass = await refreshDueRepos(deps({ MAX_ACTIVE_RUNS: '4' }));

    expect(pass).toEqual({ requested: 2, skipped: 0, capacityReached: true });
    expect((await queued()).map((r) => r.requestedKey)).toEqual(['acme/a', 'acme/b']);
    expect(schedulerCapacity(1)).toBe(1);
    expect(schedulerCapacity(5)).toBe(3);
  });

  test('runs already active (from the web app) count against that share', async () => {
    await repoWithLiveRun('old', 7);
    for (const name of ['x1', 'x2', 'x3']) {
      await db
        .insert(schema.runs)
        .values(buildRun({ requestedKey: `other/${name}`, status: 'queued' }));
    }
    // 3 active of 6: the half left for interactive requests is not touched.
    expect(await refreshDueRepos(deps({ MAX_ACTIVE_RUNS: '6' }))).toEqual({
      requested: 0,
      skipped: 0,
      capacityReached: true,
    });
    expect(await refreshDueRepos(deps({ MAX_ACTIVE_RUNS: '8' }))).toMatchObject({ requested: 1 });
  });

  test('requests at most a few runs per pass; the rest wait for the next one', async () => {
    for (let i = 0; i < MAX_REQUESTS_PER_PASS + 2; i++) await repoWithLiveRun(`r${i}`, 20 + i);
    const first = await refreshDueRepos(deps({ MAX_ACTIVE_RUNS: '100' }));
    expect(first).toEqual({ requested: MAX_REQUESTS_PER_PASS, skipped: 0, capacityReached: false });
    const second = await refreshDueRepos(deps({ MAX_ACTIVE_RUNS: '100' }));
    expect(second.requested).toBe(2);
  });

  test('a repository still in its cooldown is left out, so it cannot take the place of a later one', async () => {
    // Both are older than the interval; only the second is also past the cooldown.
    await repoWithLiveRun('cooling', 7);
    await repoWithLiveRun('ready', 9);
    const pass = await refreshDueRepos(
      deps({ REFRESH_COOLDOWN_MINUTES: String(8 * 60), MAX_ACTIVE_RUNS: '100' }),
    );
    expect(pass).toEqual({ requested: 1, skipped: 0, capacityReached: false });
    expect((await queued()).map((r) => r.requestedKey)).toEqual(['acme/ready']);
  });

  test('private repositories are refreshed only when private repositories are allowed', async () => {
    await repoWithLiveRun('secret', 9, { isPrivate: true });
    expect((await refreshDueRepos(deps())).requested).toBe(0);
    expect((await refreshDueRepos(deps({ ALLOW_PRIVATE_REPOS: 'true' }))).requested).toBe(1);
  });

  test('a repository that is requested twice in a row gets one run', async () => {
    await repoWithLiveRun('old', 7);
    expect((await refreshDueRepos(deps())).requested).toBe(1);
    expect((await refreshDueRepos(deps())).requested).toBe(0);
    expect(await queued()).toHaveLength(1);
  });
});

describe('createScheduledRefresh', () => {
  test('the loop requests due repositories and stops cleanly', async () => {
    await repoWithLiveRun('old', 7);
    const refresh = createScheduledRefresh(deps(), { tickMs: 10 });
    refresh.start();
    for (let i = 0; i < 100 && (await queued()).length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await refresh.stop();
    expect(await queued()).toHaveLength(1);
  });

  test('with an interval of 0 the loop never starts', async () => {
    await repoWithLiveRun('old', 100);
    const refresh = createScheduledRefresh(deps({ REFRESH_INTERVAL_HOURS: '0' }), { tickMs: 10 });
    refresh.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await refresh.stop();
    expect(await queued()).toHaveLength(0);
  });
});
