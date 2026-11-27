import { closeDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import { getLatestRunFor } from '@shiplog/db/read';
import { resetDb, seedDemo, setupTestDb } from '@shiplog/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { analyzeRepoInput } from './analyze';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(async () => {
  await resetDb(db);
});
afterAll(async () => {
  await closeDb(db);
});

function analyze(
  input: unknown,
  limits: { cooldownMinutes?: number; maxActiveRuns?: number } = {},
) {
  return analyzeRepoInput(
    {
      request: (owner, name) =>
        requestAnalysis(db, {
          owner,
          name,
          now: new Date(),
          cooldownMinutes: limits.cooldownMinutes ?? 60,
          maxActiveRuns: limits.maxActiveRuns ?? 20,
        }),
      logError: vi.fn(),
    },
    input,
  );
}

function runIdOf(outcome: Awaited<ReturnType<typeof analyze>>): string {
  if (!outcome.ok) throw new Error('expected success');
  return new URL(outcome.redirectTo, 'http://x').searchParams.get('run') ?? '';
}

describe('analyzing a repository from the landing form', () => {
  test('a valid repository creates a queued run and goes to its progress page', async () => {
    const outcome = await analyze({ repo: 'https://github.com/Acme/Widget.git' });
    expect(outcome.ok).toBe(true);
    const runId = runIdOf(outcome);
    expect(outcome).toEqual({ ok: true, redirectTo: `/r/Acme/Widget/analyzing?run=${runId}` });

    const run = await getLatestRunFor(db, { owner: 'acme', name: 'widget' });
    expect(run).toMatchObject({ id: runId, status: 'queued', requestedOwner: 'Acme' });
  });

  test('resubmitting while the run is active returns the same run, however it is spelled', async () => {
    const first = runIdOf(await analyze({ repo: 'acme/widget' }));
    expect(runIdOf(await analyze({ repo: 'acme/widget' }))).toBe(first);
    expect(runIdOf(await analyze({ repo: 'github.com/ACME/Widget/pull/12' }))).toBe(first);
    expect(runIdOf(await analyze({ repo: 'git@github.com:acme/widget.git' }))).toBe(first);
  });

  test('invalid input creates nothing', async () => {
    const outcome = await analyze({ repo: 'https://example.com/acme/widget' });
    expect(outcome).toMatchObject({ ok: false, code: 'INVALID_REPO_URL' });
    expect(await getLatestRunFor(db, { owner: 'acme', name: 'widget' })).toBeNull();
  });

  test('a repository analyzed within the cooldown goes straight to its dashboard', async () => {
    await seedDemo(db);
    const outcome = await analyze({ repo: 'demo/shiplog-demo' }, { cooldownMinutes: 10_000_000 });
    expect(outcome).toEqual({ ok: true, redirectTo: '/r/demo/shiplog-demo' });
  });

  test('when too many runs are active the form gets friendly copy and no run is created', async () => {
    await analyze({ repo: 'acme/one' }, { maxActiveRuns: 1 });
    const outcome = await analyze({ repo: 'acme/two' }, { maxActiveRuns: 1 });
    expect(outcome).toEqual({
      ok: false,
      code: 'CAPACITY_EXCEEDED',
      message: 'Too many analyses are running right now. Please try again later.',
    });
    expect(await getLatestRunFor(db, { owner: 'acme', name: 'two' })).toBeNull();
  });
});
