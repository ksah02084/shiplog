import { batched } from '@shiplog/core';
import { eq, getTableColumns, getTableName } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../client';
import {
  runAreaPersonStats,
  runAreaPersonWeekly,
  runAreas,
  runFeatureClusters,
  runFiles,
  runPersonStats,
  runPersonWeekly,
  runPrCredits,
  runPrs,
  runRepoStats,
  runRepoWeekly,
} from '../schema';
import { copyRows } from './copy';

// Per-run aggregates written by `aggregating` (ADR 0003). A run owns its rows: the stage deletes
// them first and inserts again, so a retry converges to the same tables. Inserts are batched under
// Postgres' 65,535 bind-parameter limit.

const MAX_ROWS_PER_STATEMENT = 1000;
const MAX_PARAMETERS = 60_000;

type RunTable = PgTable & { runId: AnyPgColumn };
type Row<T extends { $inferInsert: unknown }> = Omit<T['$inferInsert'], 'runId'>;

export type RunFileRow = Row<typeof runFiles>;
export type RunAreaRow = Row<typeof runAreas>;
export type RunAreaPersonStatsRow = Row<typeof runAreaPersonStats>;
export type RunAreaPersonWeeklyRow = Row<typeof runAreaPersonWeekly>;
export type RunPersonStatsRow = Row<typeof runPersonStats>;
export type RunPersonWeeklyRow = Row<typeof runPersonWeekly>;
export type RunPrRow = Row<typeof runPrs>;
export type RunPrCreditRow = Row<typeof runPrCredits>;
export type RunFeatureClusterRow = Row<typeof runFeatureClusters>;
export type RunRepoStatsRow = Row<typeof runRepoStats>;
export type RunRepoWeeklyRow = Row<typeof runRepoWeekly>;

/** Rows per INSERT so that `rows x columns` stays under the bind-parameter limit. */
const chunkSize = (table: PgTable): number =>
  Math.min(
    MAX_ROWS_PER_STATEMENT,
    Math.floor(MAX_PARAMETERS / Object.keys(getTableColumns(table)).length),
  );

/** Batched INSERT of rows with the run id added. */
async function insertRows(db: Db, table: RunTable, runId: string, rows: readonly object[]) {
  for await (const chunk of batched(rows, chunkSize(table))) {
    await db.insert(table).values(chunk.map((row) => ({ runId, ...row })) as never);
  }
}

/** Drizzle maps camelCase keys to snake_case columns (`casing: 'snake_case'`). */
const toSnakeCase = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * Bulk `COPY` of rows (objects keyed like the table's Drizzle columns) with the run id added.
 * For tables that can reach hundreds of thousands of rows.
 */
async function copyTable(db: Db, table: RunTable, runId: string, rows: readonly object[]) {
  if (rows.length === 0) return;
  const columns = Object.entries(getTableColumns(table));
  await copyRows(
    db,
    getTableName(table),
    columns.map(([key]) => toSnakeCase(key)),
    (function* () {
      for (const row of rows as readonly Record<string, unknown>[]) {
        yield columns.map(([key]) => (key === 'runId' ? runId : row[key]));
      }
    })(),
  );
}

/**
 * Deletes every aggregate the `aggregating` stage owns for the run. `run_person_narratives` belongs
 * to the summarizing stage and is left alone.
 */
export async function deleteRunAggregates(db: Db, runId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(runFiles).where(eq(runFiles.runId, runId));
    await tx.delete(runAreas).where(eq(runAreas.runId, runId));
    await tx.delete(runAreaPersonStats).where(eq(runAreaPersonStats.runId, runId));
    await tx.delete(runAreaPersonWeekly).where(eq(runAreaPersonWeekly.runId, runId));
    await tx.delete(runPersonStats).where(eq(runPersonStats.runId, runId));
    await tx.delete(runPersonWeekly).where(eq(runPersonWeekly.runId, runId));
    await tx.delete(runPrs).where(eq(runPrs.runId, runId));
    await tx.delete(runPrCredits).where(eq(runPrCredits.runId, runId));
    await tx.delete(runFeatureClusters).where(eq(runFeatureClusters.runId, runId));
    await tx.delete(runRepoStats).where(eq(runRepoStats.runId, runId));
    await tx.delete(runRepoWeekly).where(eq(runRepoWeekly.runId, runId));
  });
}

/** `run_files`: one row per HEAD file, so potentially millions. */
export const writeRunFiles = (db: Db, runId: string, rows: readonly RunFileRow[]) =>
  copyTable(db, runFiles, runId, rows);

export const writeRunAreas = (db: Db, runId: string, rows: readonly RunAreaRow[]) =>
  insertRows(db, runAreas, runId, rows);

/** `run_area_person_stats`: (area, person) pairs, up to millions. */
export const writeRunAreaPersonStats = (
  db: Db,
  runId: string,
  rows: readonly RunAreaPersonStatsRow[],
) => copyTable(db, runAreaPersonStats, runId, rows);

/** `run_area_person_weekly`: the largest table. */
export const writeRunAreaPersonWeekly = (
  db: Db,
  runId: string,
  rows: readonly RunAreaPersonWeeklyRow[],
) => copyTable(db, runAreaPersonWeekly, runId, rows);

export const writeRunPersonStats = (db: Db, runId: string, rows: readonly RunPersonStatsRow[]) =>
  insertRows(db, runPersonStats, runId, rows);

/** `run_person_weekly`: up to a few hundred thousand rows. */
export const writeRunPersonWeekly = (db: Db, runId: string, rows: readonly RunPersonWeeklyRow[]) =>
  copyTable(db, runPersonWeekly, runId, rows);

export const writeRunPrs = (db: Db, runId: string, rows: readonly RunPrRow[]) =>
  insertRows(db, runPrs, runId, rows);

/** `run_pr_credits`: a few rows per merged PR. */
export const writeRunPrCredits = (db: Db, runId: string, rows: readonly RunPrCreditRow[]) =>
  copyTable(db, runPrCredits, runId, rows);

export const writeRunFeatureClusters = (
  db: Db,
  runId: string,
  rows: readonly RunFeatureClusterRow[],
) => insertRows(db, runFeatureClusters, runId, rows);

export async function writeRunRepoStats(db: Db, runId: string, row: RunRepoStatsRow) {
  await db.insert(runRepoStats).values({ runId, ...row });
}

/** `run_repo_weekly`: one row per active week, a few hundred to a few thousand. */
export const writeRunRepoWeekly = (db: Db, runId: string, rows: readonly RunRepoWeeklyRow[]) =>
  insertRows(db, runRepoWeekly, runId, rows);
