import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import * as schema from '../src/schema';
import { buildPerson, buildRepo, buildRun, fakeSha, resetDb, setupTestDb } from '../src/testing';
import { CHECK_VIOLATION, pgErrorCode, UNIQUE_VIOLATION } from './test-db';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

async function insertRepo() {
  const [repo] = await db.insert(schema.repos).values(buildRepo()).returning();
  if (!repo) throw new Error('repo insert failed');
  return repo;
}

describe('runs', () => {
  test('two queued runs with the same requested_key are rejected', async () => {
    await db.insert(schema.runs).values(buildRun({ requestedKey: 'acme/app', status: 'queued' }));
    const second = db
      .insert(schema.runs)
      .values(buildRun({ requestedKey: 'acme/app', status: 'queued' }));
    await expect(second).rejects.toSatisfy((e) => pgErrorCode(e) === UNIQUE_VIOLATION);
  });

  test('a queued and a running run with the same requested_key are rejected', async () => {
    await db.insert(schema.runs).values(buildRun({ requestedKey: 'acme/app', status: 'queued' }));
    const second = db
      .insert(schema.runs)
      .values(buildRun({ requestedKey: 'acme/app', status: 'running' }));
    await expect(second).rejects.toSatisfy((e) => pgErrorCode(e) === UNIQUE_VIOLATION);
  });

  test('two active runs for the same repo_id are rejected', async () => {
    const repo = await insertRepo();
    await db.insert(schema.runs).values(buildRun({ repoId: repo.id, status: 'queued' }));
    const second = db.insert(schema.runs).values(buildRun({ repoId: repo.id, status: 'running' }));
    await expect(second).rejects.toSatisfy((e) => pgErrorCode(e) === UNIQUE_VIOLATION);
  });

  test('a ready run and a queued run for the same repo are allowed', async () => {
    const repo = await insertRepo();
    const key = 'acme/app';
    await db
      .insert(schema.runs)
      .values(buildRun({ repoId: repo.id, requestedKey: key, status: 'ready' }));
    await db
      .insert(schema.runs)
      .values(buildRun({ repoId: repo.id, requestedKey: key, status: 'queued' }));
    expect(await db.select().from(schema.runs)).toHaveLength(2);
  });

  test('runs without a repo_id do not collide on the per-repo index', async () => {
    await db.insert(schema.runs).values(buildRun({ status: 'queued' }));
    await db.insert(schema.runs).values(buildRun({ status: 'queued' }));
    expect(await db.select().from(schema.runs)).toHaveLength(2);
  });

  test('id defaults to a v7 uuid', async () => {
    const [run] = await db.insert(schema.runs).values(buildRun()).returning();
    expect(run?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  test('status defaults to queued and json columns to empty values', async () => {
    const [run] = await db.insert(schema.runs).values(buildRun()).returning();
    expect(run).toMatchObject({ status: 'queued', stages: {}, warnings: [], progress: null });
  });
});

describe('repos', () => {
  test('owner_lower and name_lower are generated and unique together', async () => {
    const [repo] = await db
      .insert(schema.repos)
      .values(buildRepo({ owner: 'Acme', name: 'Widgets' }))
      .returning();
    expect(repo).toMatchObject({ ownerLower: 'acme', nameLower: 'widgets' });
    const clash = db.insert(schema.repos).values(buildRepo({ owner: 'ACME', name: 'widgets' }));
    await expect(clash).rejects.toSatisfy((e) => pgErrorCode(e) === UNIQUE_VIOLATION);
  });

  test('deleting the current run clears the read pointer', async () => {
    const repo = await insertRepo();
    const [run] = await db
      .insert(schema.runs)
      .values(buildRun({ repoId: repo.id, status: 'ready' }))
      .returning();
    if (!run) throw new Error('run insert failed');
    await db.update(schema.repos).set({ currentRunId: run.id }).where(eq(schema.repos.id, repo.id));
    await db.delete(schema.runs).where(eq(schema.runs.id, run.id));
    const [after] = await db.select().from(schema.repos).where(eq(schema.repos.id, repo.id));
    expect(after?.currentRunId).toBeNull();
  });

  test('sha columns must be 40 or 64 characters', async () => {
    const tooShort = db.insert(schema.repos).values(buildRepo({ lastAnalyzedSha: 'abc123' }));
    await expect(tooShort).rejects.toSatisfy((e) => pgErrorCode(e) === CHECK_VIOLATION);
    await db.insert(schema.repos).values(buildRepo({ lastAnalyzedSha: fakeSha() }));
    await db.insert(schema.repos).values(buildRepo({ lastAnalyzedSha: 'a'.repeat(64) }));
  });
});

describe('people', () => {
  test('rejects a row with neither github_user_id nor unlinked_key', async () => {
    const insert = db
      .insert(schema.people)
      .values(buildPerson({ githubUserId: null, unlinkedKey: null }));
    await expect(insert).rejects.toSatisfy((e) => pgErrorCode(e) === CHECK_VIOLATION);
  });

  test('accepts either key on its own', async () => {
    await db.insert(schema.people).values(buildPerson({ githubUserId: 42, unlinkedKey: null }));
    await db
      .insert(schema.people)
      .values(buildPerson({ kind: 'unlinked', githubUserId: null, unlinkedKey: 'hmac-1' }));
    expect(await db.select().from(schema.people)).toHaveLength(2);
  });

  test('login_lower is generated and unique, and null logins may repeat', async () => {
    const [person] = await db
      .insert(schema.people)
      .values(buildPerson({ login: 'Octo-Cat' }))
      .returning();
    expect(person?.loginLower).toBe('octo-cat');
    const clash = db.insert(schema.people).values(buildPerson({ login: 'OCTO-CAT' }));
    await expect(clash).rejects.toSatisfy((e) => pgErrorCode(e) === UNIQUE_VIOLATION);
    await db.insert(schema.people).values(buildPerson({ login: null }));
    await db.insert(schema.people).values(buildPerson({ login: null }));
  });

  test('id is a generated identity', async () => {
    const [a, b] = await db
      .insert(schema.people)
      .values([buildPerson(), buildPerson()])
      .returning();
    expect(typeof a?.id).toBe('number');
    expect(b?.id).toBeGreaterThan(a?.id ?? 0);
  });
});
