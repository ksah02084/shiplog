import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import * as schema from '../src/schema';
import { resetDb, setupTestDb } from '../src/testing';
import {
  ALL_TABLES,
  countRows,
  GLOBAL_TABLES,
  listTables,
  REPO_SCOPED_TABLES,
  RUN_SCOPED_TABLES,
  seedEverything,
  tableNames,
} from './test-db';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

async function expectEmpty(tables: typeof ALL_TABLES) {
  for (const table of tables) {
    expect(await countRows(db, table), tableNames([table])[0]).toBe(0);
  }
}

async function expectNotEmpty(tables: typeof ALL_TABLES) {
  for (const table of tables) {
    expect(await countRows(db, table), tableNames([table])[0]).toBeGreaterThan(0);
  }
}

test('the table groups cover every table in the database', async () => {
  expect(tableNames(ALL_TABLES).sort()).toEqual(await listTables(db));
});

describe('cascades', () => {
  test('deleting a repo deletes every repo-scoped table and every run_* table', async () => {
    const { repoId } = await seedEverything(db);
    await expectNotEmpty(ALL_TABLES);

    await db.delete(schema.repos).where(eq(schema.repos.id, repoId));

    await expectEmpty([...REPO_SCOPED_TABLES, ...RUN_SCOPED_TABLES]);
    await expect(countRows(db, schema.repos)).resolves.toBe(0);
    // Cross-repo tables are untouched.
    await expectNotEmpty([schema.people, schema.emailResolutions, schema.httpEtags]);
  });

  test('deleting a run deletes every run_* table and nothing else', async () => {
    const { runId } = await seedEverything(db);

    await db.delete(schema.runs).where(eq(schema.runs.id, runId));

    await expectEmpty(RUN_SCOPED_TABLES);
    const baseFacts = REPO_SCOPED_TABLES.filter((table) => table !== schema.runs);
    await expectNotEmpty([...GLOBAL_TABLES, ...baseFacts]);
  });
});
