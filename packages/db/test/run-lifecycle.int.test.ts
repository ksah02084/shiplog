import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import { requestAnalysis } from '../src/commands';
import { getLatestRunFor, getRunStatus } from '../src/read';
import { pullRequests, repoNames, repos, runEvents, runs } from '../src/schema';
import {
  buildPullRequest,
  buildRepo,
  buildRepoName,
  buildRun,
  fakeSha,
  resetDb,
  setupTestDb,
} from '../src/testing';
import { getRunRecord } from '../src/worker';
import {
  addRunWarnings,
  attachRepoToRun,
  claimQueuedRuns,
  completeRun,
  deleteExpiredRuns,
  failRun,
  findStaleRuns,
  markStageFinished,
  markStageStarted,
  setRunProgress,
  setRunWaiting,
  writeRunEvent,
} from '../src/write';
import { countRows } from './test-db';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const NOW = new Date('2026-03-01T12:00:00.000Z');
const MINUTE = 60_000;
const input = { owner: 'Acme', name: 'Widgets', now: NOW, cooldownMinutes: 60, maxActiveRuns: 5 };

async function insertRepo(over: Partial<typeof repos.$inferInsert> = {}): Promise<number> {
  const [repo] = await db.insert(repos).values(buildRepo(over)).returning();
  if (!repo) throw new Error('repo insert failed');
  await db
    .insert(repoNames)
    .values(buildRepoName({ repoId: repo.id, ownerLower: 'acme', nameLower: 'widgets' }));
  return repo.id;
}

async function insertRun(over: Partial<typeof runs.$inferInsert> = {}): Promise<string> {
  const [run] = await db.insert(runs).values(buildRun(over)).returning();
  if (!run) throw new Error('run insert failed');
  return run.id;
}

describe('requestAnalysis', () => {
  test('creates a queued full run, then returns it while it is active', async () => {
    const first = await requestAnalysis(db, input);
    expect(first.kind).toBe('created');
    const run = await getRunRecord(db, first.runId);
    expect(run).toMatchObject({
      status: 'queued',
      kind: 'full',
      requestedKey: 'acme/widgets',
      requestedOwner: 'Acme',
    });

    const again = await requestAnalysis(db, { ...input, owner: 'ACME', name: 'widgets' });
    expect(again).toEqual({ kind: 'existing_active', runId: first.runId });
  });

  test('concurrent requests for one name create exactly one run', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => requestAnalysis(db, input)));
    expect(results.filter((r) => r.kind === 'created')).toHaveLength(1);
    expect(new Set(results.map((r) => r.runId)).size).toBe(1);
    expect(await countRows(db, runs)).toBe(1);
  });

  test('returns the live run during the cooldown, including under an old name', async () => {
    const repoId = await insertRepo();
    const runId = await insertRun({
      repoId,
      status: 'ready',
      finishedAt: new Date(NOW.getTime() - 10 * MINUTE),
    });
    expect(await requestAnalysis(db, input)).toEqual({ kind: 'cooldown', runId });

    const expired = await requestAnalysis(db, {
      ...input,
      now: new Date(NOW.getTime() + 61 * MINUTE),
    });
    expect(expired.kind).toBe('created');
  });

  test('throws CAPACITY_EXCEEDED at the active-run limit', async () => {
    await requestAnalysis(db, { ...input, name: 'a', maxActiveRuns: 2 });
    await requestAnalysis(db, { ...input, name: 'b', maxActiveRuns: 2 });
    await expect(
      requestAnalysis(db, { ...input, name: 'c', maxActiveRuns: 2 }),
    ).rejects.toMatchObject({
      code: 'CAPACITY_EXCEEDED',
    });
  });
});

describe('requestAnalysis kind', () => {
  const later = { ...input, now: new Date(NOW.getTime() + 120 * MINUTE) };

  /** A repository with a live run, as a completed analysis leaves it. */
  async function withLiveRun(over: Partial<typeof repos.$inferInsert> = {}): Promise<string> {
    const repoId = await insertRepo({ lastAnalyzedSha: fakeSha(1), ...over });
    const live = await insertRun({
      repoId,
      status: 'ready',
      finishedAt: new Date(NOW.getTime() - 10 * MINUTE),
    });
    await db.update(repos).set({ currentRunId: live }).where(eq(repos.id, repoId));
    return live;
  }

  test('is incremental on top of the live run of a known repository, under any of its names', async () => {
    const live = await withLiveRun();
    const result = await requestAnalysis(db, { ...later, owner: 'ACME', name: 'WIDGETS' });
    expect(result.kind).toBe('created');
    expect(result.runKind).toBe('incremental');
    expect(await getRunRecord(db, result.runId)).toMatchObject({
      kind: 'incremental',
      baseRunId: live,
    });
  });

  test('is full for a repository nobody has analyzed, or one without a completed analysis to build on', async () => {
    const fresh = await requestAnalysis(db, { ...later, name: 'never-seen' });
    expect(fresh.runKind).toBe('full');
    expect(await getRunRecord(db, fresh.runId)).toMatchObject({ kind: 'full', baseRunId: null });

    const live = await withLiveRun({ lastAnalyzedSha: null });
    expect(live).toBeTruthy();
    const noSha = await requestAnalysis(db, later);
    expect(noSha.runKind).toBe('full');
  });

  test('is full when forced, even with a live run (the operator CLI)', async () => {
    await withLiveRun();
    const forced = await requestAnalysis(db, { ...later, kind: 'full' });
    expect(forced.runKind).toBe('full');
    expect(await getRunRecord(db, forced.runId)).toMatchObject({ kind: 'full', baseRunId: null });
  });
});

describe('claimQueuedRuns', () => {
  test('claims oldest first up to the limit and never twice, even concurrently', async () => {
    for (const name of ['a', 'b', 'c', 'd']) {
      await requestAnalysis(db, {
        ...input,
        name,
        now: new Date(NOW.getTime() + 1000 * name.charCodeAt(0)),
      });
    }
    const [first, second] = await Promise.all([
      claimQueuedRuns(db, { limit: 3, now: NOW }),
      claimQueuedRuns(db, { limit: 3, now: NOW }),
    ]);
    const ids = [...first, ...second].map((run) => run.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    const run = await getRunRecord(db, ids[0] as string);
    expect(run).toMatchObject({ status: 'running', stage: 'cloning', heartbeatAt: NOW });
    expect(await claimQueuedRuns(db, { limit: 3, now: NOW })).toEqual([]);
  });
});

describe('stage bookkeeping', () => {
  test('tracks attempts, progress, waiting and warnings', async () => {
    const runId = await insertRun({ status: 'running', stage: 'cloning' });
    await markStageStarted(db, { runId, stage: 'cloning', now: NOW });
    await setRunProgress(db, { runId, progress: { done: 1, total: null, label: 'x' }, now: NOW });
    await setRunWaiting(db, { runId, until: new Date(NOW.getTime() + MINUTE), now: NOW });
    let run = await getRunRecord(db, runId);
    expect(run?.progress).toEqual({ done: 1, total: null, label: 'x' });
    expect(run?.waitingUntil).toEqual(new Date(NOW.getTime() + MINUTE));
    expect(run?.stages.cloning).toMatchObject({ status: 'running', attempts: 1 });

    const later = new Date(NOW.getTime() + 5 * MINUTE);
    await markStageStarted(db, { runId, stage: 'cloning', now: later });
    run = await getRunRecord(db, runId);
    expect(run?.stages.cloning).toMatchObject({
      status: 'running',
      attempts: 2,
      startedAt: NOW.toISOString(),
    });
    expect(run?.waitingUntil).toBeNull();
    expect(run?.progress).toBeNull();

    await markStageFinished(db, { runId, stage: 'cloning', status: 'done', now: later });
    run = await getRunRecord(db, runId);
    expect(run?.stages.cloning).toMatchObject({ status: 'done', finishedAt: later.toISOString() });

    const warning = { code: 'prs_truncated', message: 'm' } as const;
    await addRunWarnings(db, { runId, warnings: [warning] });
    await addRunWarnings(db, { runId, warnings: [{ ...warning, message: 'newer' }] });
    expect((await getRunRecord(db, runId))?.warnings).toEqual([{ ...warning, message: 'newer' }]);
  });

  test('finds only running runs with a stale heartbeat', async () => {
    const stale = await insertRun({
      status: 'running',
      stage: 'scanning_history',
      heartbeatAt: new Date(NOW.getTime() - 20 * MINUTE),
    });
    await insertRun({ status: 'running', stage: 'cloning', heartbeatAt: NOW });
    await insertRun({ status: 'queued' });
    const found = await findStaleRuns(db, {
      staleBefore: new Date(NOW.getTime() - 10 * MINUTE),
      limit: 10,
    });
    expect(found).toEqual([{ id: stale, stage: 'scanning_history', stages: {} }]);
  });
});

describe('attachRepoToRun', () => {
  test('attaches, and supersedes a run for a repository that already has an active run', async () => {
    const repoId = await insertRepo();
    const first = await insertRun({
      status: 'running',
      stage: 'cloning',
      requestedKey: 'acme/widgets',
    });
    const second = await insertRun({
      status: 'running',
      stage: 'cloning',
      requestedKey: 'acme/old-name',
    });

    expect(await attachRepoToRun(db, { runId: first, repoId, now: NOW })).toEqual({
      kind: 'attached',
    });
    // Re-attaching the same run is a no-op, which a retried `cloning` relies on.
    expect(await attachRepoToRun(db, { runId: first, repoId, now: NOW })).toEqual({
      kind: 'attached',
    });

    expect(await attachRepoToRun(db, { runId: second, repoId, now: NOW })).toEqual({
      kind: 'duplicate',
      duplicateOfRunId: first,
    });
    expect(await getRunRecord(db, second)).toMatchObject({
      status: 'superseded',
      duplicateOfRunId: first,
      repoId,
      finishedAt: NOW,
    });
  });

  test('two runs attaching at once: exactly one wins', async () => {
    const repoId = await insertRepo();
    const a = await insertRun({ status: 'running', requestedKey: 'acme/a' });
    const b = await insertRun({ status: 'running', requestedKey: 'acme/b' });
    const results = await Promise.all([
      attachRepoToRun(db, { runId: a, repoId, now: NOW }),
      attachRepoToRun(db, { runId: b, repoId, now: NOW }),
    ]);
    expect(results.filter((r) => r.kind === 'attached')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'duplicate')).toHaveLength(1);
  });
});

describe('completeRun', () => {
  async function runningRun(over: Partial<typeof runs.$inferInsert> = {}) {
    const repoId = await insertRepo();
    const runId = await insertRun({
      repoId,
      status: 'running',
      stage: 'summarizing',
      headSha: fakeSha(7),
      ...over,
    });
    return { repoId, runId };
  }

  test('flips current_run_id, last_analyzed_sha and the PR cursor atomically', async () => {
    const { repoId, runId } = await runningRun();
    await db
      .insert(pullRequests)
      .values([
        buildPullRequest({ repoId, number: 1, updatedAtGh: new Date('2026-01-01T00:00:00Z') }),
        buildPullRequest({ repoId, number: 2, updatedAtGh: new Date('2026-02-01T00:00:00Z') }),
      ]);

    expect(await completeRun(db, { runId, now: NOW })).toEqual({ status: 'ready' });
    const [repo] = await db.select().from(repos).where(eq(repos.id, repoId));
    expect(repo).toMatchObject({
      currentRunId: runId,
      lastAnalyzedSha: fakeSha(7),
      prsCursor: new Date('2026-02-01T00:00:00Z'),
    });
    expect(await getRunRecord(db, runId)).toMatchObject({
      status: 'ready',
      stage: null,
      finishedAt: NOW,
    });
    // A second call after the flip changes nothing.
    expect(await completeRun(db, { runId, now: new Date(NOW.getTime() + MINUTE) })).toEqual({
      status: 'noop',
    });
    expect((await getRunRecord(db, runId))?.finishedAt).toEqual(NOW);
  });

  test('warnings make it partial, and the PR cursor is stored even for a truncated PR list', async () => {
    const { repoId, runId } = await runningRun({
      warnings: [{ code: 'prs_truncated', message: 'm' }],
    });
    await db.insert(pullRequests).values(buildPullRequest({ repoId, number: 1 }));
    expect(await completeRun(db, { runId, now: NOW })).toEqual({ status: 'partial' });
    const [repo] = await db.select().from(repos).where(eq(repos.id, repoId));
    expect(repo?.currentRunId).toBe(runId);
    expect(repo?.prsCursor).toEqual(new Date('2026-01-01T00:00:00Z'));
  });

  test('the informational summaries_disabled warning alone leaves the run ready', async () => {
    const { runId } = await runningRun({
      warnings: [{ code: 'summaries_disabled', message: 'm' }],
    });
    expect(await completeRun(db, { runId, now: NOW })).toEqual({ status: 'ready' });
  });

  test('summaries_disabled next to a real warning still makes it partial', async () => {
    const { runId } = await runningRun({
      warnings: [
        { code: 'summaries_disabled', message: 'm' },
        { code: 'prs_truncated', message: 'm' },
      ],
    });
    expect(await completeRun(db, { runId, now: NOW })).toEqual({ status: 'partial' });
  });

  test('a failed run never becomes current and leaves the previous one live', async () => {
    const { repoId, runId: previous } = await runningRun();
    await completeRun(db, { runId: previous, now: NOW });
    const next = await insertRun({ repoId, status: 'running', stage: 'fetching_github' });
    await failRun(db, { runId: next, code: 'GITHUB_AUTH', message: 'safe', now: NOW });
    expect(await completeRun(db, { runId: next, now: NOW })).toEqual({ status: 'noop' });
    const [repo] = await db.select().from(repos).where(eq(repos.id, repoId));
    expect(repo?.currentRunId).toBe(previous);
    expect(await getRunRecord(db, next)).toMatchObject({
      status: 'failed',
      errorCode: 'GITHUB_AUTH',
      errorMessage: 'safe',
    });
  });
});

describe('deleteExpiredRuns', () => {
  test('keeps the newest N completed runs and never the current one', async () => {
    const repoId = await insertRepo();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(
        await insertRun({
          repoId,
          status: i % 2 === 0 ? 'ready' : 'partial',
          requestedKey: `acme/r${i}`,
          finishedAt: new Date(NOW.getTime() + i * MINUTE),
        }),
      );
    }
    const failed = await insertRun({ repoId, status: 'failed', requestedKey: 'acme/f' });
    // The oldest run is still the live one.
    await db.update(repos).set({ currentRunId: ids[0] }).where(eq(repos.id, repoId));

    expect(await deleteExpiredRuns(db, { repoId, retention: 2 })).toBe(2);
    const left = (await db.select({ id: runs.id }).from(runs)).map((r) => r.id).sort();
    expect(left).toEqual([ids[0], ids[3], ids[4], failed].sort());
  });
});

describe('run status reads', () => {
  test('getRunStatus and getLatestRunFor expose progress without internals', async () => {
    const created = await requestAnalysis(db, input);
    await writeRunEvent(db, {
      runId: created.runId,
      level: 'info',
      stage: null,
      code: 'x',
      message: 'm',
      at: NOW,
    });
    expect(await countRows(db, runEvents)).toBe(1);

    const status = await getRunStatus(db, created.runId);
    expect(status).toMatchObject({
      id: created.runId,
      status: 'queued',
      repo: null,
      requestedOwner: 'Acme',
    });
    expect(await getLatestRunFor(db, { owner: 'acme', name: 'WIDGETS' })).toMatchObject({
      id: created.runId,
    });
    expect(await getLatestRunFor(db, { owner: 'acme', name: 'other' })).toBeNull();
    expect(await getRunStatus(db, '00000000-0000-7000-8000-000000000000')).toBeNull();
  });
});
