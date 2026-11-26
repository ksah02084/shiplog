import { sha256Hex } from '@shiplog/core';
import type { Db } from '@shiplog/db';
import * as schema from '@shiplog/db/schema';
import { getTableName, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

/** Per-run tables the `aggregating` stage owns. */
export const AGGREGATE_TABLES: PgTable[] = [
  schema.runRepoStats,
  schema.runRepoWeekly,
  schema.runFiles,
  schema.runAreas,
  schema.runAreaPersonStats,
  schema.runAreaPersonWeekly,
  schema.runPersonStats,
  schema.runPersonWeekly,
  schema.runPrs,
  schema.runPrCredits,
  schema.runFeatureClusters,
];

const TIMESTAMP_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?\+00:00$/;

/** Row JSON from Postgres with timestamps turned back into `Date`s. */
function revive(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === 'string' && TIMESTAMP_RE.test(value) ? new Date(value) : value,
    ]),
  );
}

/**
 * Every row of every aggregate table of a run, in a stable order, without the run id. Columns keep
 * their snake_case names; numbers are plain numbers (`to_jsonb`), unlike the driver's raw bigints.
 */
export async function readRunTables(
  db: Db,
  runId: string,
): Promise<Record<string, Record<string, unknown>[]>> {
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const table of AGGREGATE_TABLES) {
    const rows = await db.execute<{ row: Record<string, unknown> }>(
      sql`select to_jsonb(t) as row from ${table} t where t.run_id = ${runId}::uuid order by t`.inlineParams(),
    );
    out[getTableName(table)] = rows.map(({ row }) => {
      const { run_id: _runId, ...rest } = row;
      return revive(rest);
    });
  }
  return out;
}

/** One digest per aggregate table, for equality checks across re-runs. */
export async function digestRunTables(db: Db, runId: string): Promise<Record<string, string>> {
  const tables = await readRunTables(db, runId);
  return Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [
      name,
      sha256Hex(rows.map((row) => JSON.stringify(row)).join('\n')),
    ]),
  );
}

const PERSON_COLUMNS = new Set(['person_id', 'top_owner_person_id']);

/**
 * `readRunTables` in a form that does not depend on database ids: person ids become their natural
 * key (`gh:<GitHub user id>` or `unlinked:<hmac>`), and rows are ordered by their JSON. Used for
 * golden files.
 */
export async function readRunTablesForGolden(
  db: Db,
  runId: string,
): Promise<Record<string, Record<string, unknown>[]>> {
  const people = await db.execute<{ id: string; key: string }>(
    sql`select id::text as id, coalesce('gh:' || github_user_id, 'unlinked:' || unlinked_key) as key from people`,
  );
  const keyOf = new Map(people.map((row) => [Number(row.id), row.key]));
  const tables = await readRunTables(db, runId);
  return Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [
      name,
      rows
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([column, value]) => [
              column,
              PERSON_COLUMNS.has(column) && typeof value === 'number' ? keyOf.get(value) : value,
            ]),
          ),
        )
        .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
    ]),
  );
}
