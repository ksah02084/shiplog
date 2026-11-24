// `deleteRepo` (the operator CLI's `repo:delete`): the active-run check and the delete happen under
// the per-name advisory locks `requestAnalysis` takes, and a failing `beforeDelete` deletes nothing.

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import { requestAnalysis } from '../src/commands';
import { httpEtags, repoNames, repos, runs } from '../src/schema';
import {
  buildHttpEtag,
  buildRepo,
  buildRepoName,
  buildRun,
  resetDb,
  setupTestDb,
} from '../src/testing';
import { deleteRepo } from '../src/write';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const NOW = new Date('2026-03-01T12:00:00.000Z');

async function repoWithNames(...names: string[]): Promise<number> {
  const [repo] = await db
    .insert(repos)
    .values(buildRepo({ owner: 'acme', name: names[0] ?? 'widgets' }))
    .returning();
  const repoId = repo?.id ?? 0;
  for (const name of names) {
    await db
      .insert(repoNames)
      .values(buildRepoName({ repoId, ownerLower: 'acme', nameLower: name }));
  }
  return repoId;
}

describe('deleteRepo', () => {
  test('deletes the repository, its unattached queued runs under any of its names, and its etags', async () => {
    const repoId = await repoWithNames('widgets', 'old-name');
    await db
      .insert(runs)
      .values(buildRun({ repoId, status: 'ready', requestedKey: 'acme/widgets' }));
    await db
      .insert(httpEtags)
      .values([
        buildHttpEtag({ key: 'get /repos/acme/widgets' }),
        buildHttpEtag({ key: 'get /repos/acme/old-name' }),
        buildHttpEtag({ key: 'get /repos/acme/other' }),
      ]);

    const result = await deleteRepo(db, { repoId, force: true });

    expect(result).toEqual({ kind: 'deleted', runs: 1, etags: 2 });
    expect(await db.select().from(repos)).toHaveLength(0);
    expect((await db.select().from(httpEtags)).map((e) => e.key)).toEqual([
      'get /repos/acme/other',
    ]);
  });

  test('refuses while a run is active under any name of the repository, unless forced', async () => {
    const repoId = await repoWithNames('widgets', 'old-name');
    // Queued under the old name, not attached to the repository yet.
    const queued = await requestAnalysis(db, {
      owner: 'acme',
      name: 'old-name',
      now: NOW,
      cooldownMinutes: 0,
      maxActiveRuns: 5,
    });

    const refused = await deleteRepo(db, { repoId });
    expect(refused).toEqual({ kind: 'active', runs: [{ id: queued.runId, status: 'queued' }] });
    expect(await db.select().from(repos)).toHaveLength(1);

    const forced = await deleteRepo(db, { repoId, force: true });
    expect(forced.kind).toBe('deleted');
    expect(await db.select().from(runs).where(eq(runs.id, queued.runId))).toHaveLength(0);
  });

  test('a beforeDelete that throws deletes nothing, and runs after the active-run check', async () => {
    const repoId = await repoWithNames('widgets');
    await db.insert(httpEtags).values(buildHttpEtag({ key: 'get /repos/acme/widgets' }));
    await expect(
      deleteRepo(db, {
        repoId,
        beforeDelete: async () => {
          throw new Error('disk on fire');
        },
      }),
    ).rejects.toThrow('disk on fire');
    expect(await db.select().from(repos)).toHaveLength(1);
    expect(await db.select().from(httpEtags)).toHaveLength(1);

    let called = false;
    await requestAnalysis(db, {
      owner: 'acme',
      name: 'widgets',
      now: NOW,
      cooldownMinutes: 0,
      maxActiveRuns: 5,
    });
    const refused = await deleteRepo(db, {
      repoId,
      beforeDelete: async () => {
        called = true;
      },
    });
    expect(refused.kind).toBe('active');
    expect(called).toBe(false);
  });

  test('waits for a request that holds the name lock, and then sees its run', async () => {
    const repoId = await repoWithNames('widgets');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Another transaction is in the middle of `requestAnalysis` for this name: it holds the lock
    // and inserts its queued run before committing.
    const requesting = db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('acme/widgets', 0))`);
      await tx.insert(runs).values(buildRun({ requestedKey: 'acme/widgets', status: 'queued' }));
      await gate;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    let settled = false;
    const deleting = deleteRepo(db, { repoId }).then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settled).toBe(false);

    release();
    await requesting;
    const result = await deleting;
    // The run that was being requested is visible to the check: nothing was deleted.
    expect(result.kind).toBe('active');
    expect(await db.select().from(repos)).toHaveLength(1);
  });
});
