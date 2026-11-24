import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import { getLatestRunByName } from '../src/read';
import { repoNames, repos, runs } from '../src/schema';
import { buildRepo, buildRepoName, buildRun, resetDb, setupTestDb } from '../src/testing';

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

/** A repository renamed from acme/old-name to acme/new-name, analyzed under the old name. */
async function renamedRepo() {
  const repo = buildRepo({ id: 4242, owner: 'Acme', name: 'new-name' });
  await db.insert(repos).values(repo);
  await db
    .insert(repoNames)
    .values([
      buildRepoName({ repoId: 4242, ownerLower: 'acme', nameLower: 'new-name' }),
      buildRepoName({ repoId: 4242, ownerLower: 'acme', nameLower: 'old-name' }),
    ]);
  const [run] = await db
    .insert(runs)
    .values(
      buildRun({
        repoId: 4242,
        requestedOwner: 'Acme',
        requestedName: 'old-name',
        requestedKey: 'acme/old-name',
        status: 'ready',
        finishedAt: new Date('2026-03-02T12:00:00Z'),
      }),
    )
    .returning({ id: runs.id });
  return run?.id;
}

describe('getLatestRunByName', () => {
  test('finds a run through the repository when only the old name was requested', async () => {
    const runId = await renamedRepo();
    for (const name of ['new-name', 'NEW-name', 'old-name']) {
      const found = await getLatestRunByName(db, { owner: 'acme', name });
      expect(found?.id, name).toBe(runId);
      expect(found?.repo).toEqual({ owner: 'Acme', name: 'new-name' });
    }
  });

  test('a run requested under the name wins when it is newer', async () => {
    await renamedRepo();
    const [newer] = await db
      .insert(runs)
      .values(
        buildRun({
          requestedOwner: 'Acme',
          requestedName: 'new-name',
          requestedKey: 'acme/new-name',
          createdAt: new Date('2027-01-01T00:00:00Z'),
        }),
      )
      .returning({ id: runs.id });
    const found = await getLatestRunByName(db, { owner: 'acme', name: 'new-name' });
    expect(found?.id).toBe(newer?.id);
  });

  test('unknown names return null', async () => {
    await renamedRepo();
    expect(await getLatestRunByName(db, { owner: 'acme', name: 'other' })).toBeNull();
  });
});
