import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import * as schema from '../src/schema';
import { buildPerson, resetDb, setupTestDb } from '../src/testing';
import {
  ALL_TABLES,
  CHECK_VIOLATION,
  countRows,
  pgErrorCode,
  seedEverything,
  tableNames,
} from './test-db';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

test('resetDb empties every table', async () => {
  await seedEverything(db);
  for (const table of ALL_TABLES) {
    expect(await countRows(db, table), tableNames([table])[0]).toBeGreaterThan(0);
  }

  await resetDb(db);

  for (const table of ALL_TABLES) {
    expect(await countRows(db, table), tableNames([table])[0]).toBe(0);
  }
});

test('resetDb restarts identity counters', async () => {
  await db.insert(schema.people).values(buildPerson());
  await resetDb(db);
  const [person] = await db.insert(schema.people).values(buildPerson()).returning();
  expect(person?.id).toBe(1);
});

test('resetDb restarts the counter of a table that was emptied again', async () => {
  await db.insert(schema.people).values(buildPerson());
  await db.delete(schema.people);
  expect(await countRows(db, schema.people)).toBe(0);
  await resetDb(db);
  const [person] = await db.insert(schema.people).values(buildPerson()).returning();
  expect(person?.id).toBe(1);
});

test('resetDb leaves the migrations table alone', async () => {
  const rows = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
  );
  expect(rows[0]?.n).toBeGreaterThan(0);
});

test('the pg_trgm extension is installed by the first migration', async () => {
  const rows = await db.execute<{ extname: string }>(
    sql`select extname from pg_extension where extname = 'pg_trgm'`,
  );
  expect(rows).toHaveLength(1);
});

test('resetDb restarts identity counters even after a failed insert consumed a value', async () => {
  const invalid = buildPerson({ githubUserId: null, unlinkedKey: null });
  await expect(db.insert(schema.people).values(invalid)).rejects.toSatisfy(
    (e) => pgErrorCode(e) === CHECK_VIOLATION,
  );
  await resetDb(db);
  const [person] = await db.insert(schema.people).values(buildPerson()).returning();
  expect(person?.id).toBe(1);
});
