import { batched } from '@shiplog/core';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { runAreaPersonStats, runPersonStats, runPersonWeekly, runRepoStats, runs } from '../schema';

// The `analyzing_ownership` stage fills the ownership columns of rows that `aggregating` wrote
// (DATA_MODEL §7). It resets them first and writes them again inside one transaction, so a retry
// converges to the same tables.

const BATCH = 1000;

export interface PersonOwnershipRow {
  personId: number;
  survivingLines: number;
  survivingShare: number;
  survivalRate: number | null;
  modulesTopOwner: number;
  modulesSoleKnowledge: number;
}

export interface AreaOwnershipRow {
  areaId: number;
  /** Source and test lines of a module's own files; null for other areas. */
  moduleOwnershipLines: number | null;
  survivingAttributedLines: number;
  ownershipCoverage: number;
  busFactor: number | null;
  topOwnerPersonId: number | null;
  topOwnerShare: number | null;
  topOwnerLastActiveAt: Date | null;
  risk: 'none' | 'single_owner' | 'orphaned';
}

export interface RunOwnership {
  method: 'full' | 'sampled';
  coverage: number;
  survivingLinesAttributed: number;
  modulesAtRisk: number;
  persons: readonly PersonOwnershipRow[];
  /** `week` is the Monday, `YYYY-MM-DD`. */
  weekly: readonly { personId: number; week: string; survivingLines: number }[];
  /** `firstAt`/`lastAt` are used only when the (area, person) pair has no row yet. */
  areaPersons: readonly {
    areaId: number;
    personId: number;
    survivingLines: number;
    survivingShare: number;
    firstAt: Date;
    lastAt: Date;
  }[];
  areas: readonly AreaOwnershipRow[];
}

interface SetColumn {
  column: string;
  type: string;
}

/**
 * `UPDATE table t SET col = v.col FROM (VALUES …) v WHERE t.run_id = … AND t.key = v.key`, in
 * batches. Table, column and type names are code constants; values are bound parameters, cast
 * on the way in because a parameter inside `VALUES` has no type of its own.
 */
async function updateFromValues(
  tx: Pick<Db, 'execute'>,
  input: {
    table: string;
    runId: string;
    key: SetColumn;
    set: readonly SetColumn[];
    rows: readonly (readonly unknown[])[];
  },
): Promise<void> {
  const { table, runId, key, set } = input;
  const columns = [key, ...set];
  const id = (name: string) => sql.identifier(name);
  const assignments = sql.join(
    set.map((s) => sql`${id(s.column)} = v.${id(s.column)}::${sql.raw(s.type)}`),
    sql`, `,
  );
  const names = sql.join(
    columns.map((c) => id(c.column)),
    sql`, `,
  );
  for await (const batch of batched(input.rows, BATCH)) {
    const values = sql.join(
      batch.map(
        (row) =>
          sql`(${sql.join(
            row.map((value) => sql`${value}`),
            sql`, `,
          )})`,
      ),
      sql`, `,
    );
    await tx.execute(sql`
      update ${id(table)} as t set ${assignments}
      from (values ${values}) as v(${names})
      where t.run_id = ${runId}::uuid and t.${id(key.column)} = v.${id(key.column)}::${sql.raw(key.type)}
    `);
  }
}

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

/**
 * Writes the ownership columns of a run: `run_person_stats`, `run_person_weekly.surviving_lines`,
 * `run_area_person_stats`, `run_areas`, `run_repo_stats` and `runs.ownership_method/coverage`.
 * Weekly and (area, person) rows that `aggregating` did not write are created.
 */
export async function writeRunOwnership(db: Db, runId: string, rows: RunOwnership): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(runPersonStats)
      .set({
        survivingLines: 0,
        survivalRate: null,
        survivingShare: 0,
        modulesTopOwner: 0,
        modulesSoleKnowledge: 0,
      })
      .where(eq(runPersonStats.runId, runId));
    await updateFromValues(tx, {
      table: 'run_person_stats',
      runId,
      key: { column: 'person_id', type: 'bigint' },
      set: [
        { column: 'surviving_lines', type: 'float8' },
        { column: 'surviving_share', type: 'float8' },
        { column: 'survival_rate', type: 'float8' },
        { column: 'modules_top_owner', type: 'integer' },
        { column: 'modules_sole_knowledge', type: 'integer' },
      ],
      rows: rows.persons.map((p) => [
        p.personId,
        p.survivingLines,
        p.survivingShare,
        p.survivalRate,
        p.modulesTopOwner,
        p.modulesSoleKnowledge,
      ]),
    });

    await writeWeekly(tx, runId, rows.weekly);
    await writeAreaPersons(tx, runId, rows.areaPersons);

    await updateFromValues(tx, {
      table: 'run_areas',
      runId,
      key: { column: 'id', type: 'integer' },
      set: [
        { column: 'module_ownership_lines', type: 'integer' },
        { column: 'surviving_attributed_lines', type: 'float8' },
        { column: 'ownership_coverage', type: 'float8' },
        { column: 'bus_factor', type: 'smallint' },
        { column: 'top_owner_person_id', type: 'bigint' },
        { column: 'top_owner_share', type: 'float8' },
        { column: 'top_owner_last_active_at', type: 'timestamptz' },
        { column: 'risk', type: 'area_risk' },
      ],
      rows: rows.areas.map((a) => [
        a.areaId,
        a.moduleOwnershipLines,
        a.survivingAttributedLines,
        a.ownershipCoverage,
        a.busFactor,
        a.topOwnerPersonId,
        a.topOwnerShare,
        iso(a.topOwnerLastActiveAt),
        a.risk,
      ]),
    });

    await tx
      .update(runRepoStats)
      .set({
        survivingLinesAttributed: rows.survivingLinesAttributed,
        modulesAtRisk: rows.modulesAtRisk,
      })
      .where(eq(runRepoStats.runId, runId));
    await tx
      .update(runs)
      .set({ ownershipMethod: rows.method, ownershipCoverage: rows.coverage })
      .where(eq(runs.id, runId));
  });
}

type Tx = Pick<Db, 'execute' | 'update' | 'insert' | 'delete'>;

async function writeWeekly(tx: Tx, runId: string, weekly: RunOwnership['weekly']): Promise<void> {
  await tx
    .update(runPersonWeekly)
    .set({ survivingLines: 0 })
    .where(eq(runPersonWeekly.runId, runId));
  for await (const batch of batched(weekly, BATCH)) {
    await tx
      .insert(runPersonWeekly)
      .values(batch.map((row) => ({ runId, ...row })))
      .onConflictDoUpdate({
        target: [runPersonWeekly.runId, runPersonWeekly.personId, runPersonWeekly.week],
        set: { survivingLines: sql`excluded.surviving_lines` },
      });
  }
  // Weeks that only ever held surviving lines of an earlier attempt are not active weeks.
  await tx.execute(sql`
    delete from run_person_weekly where run_id = ${runId}::uuid
      and surviving_lines = 0 and commits = 0 and lines_added_effective = 0
      and lines_deleted_effective = 0 and lines_added_ownership = 0 and churn_lines = 0
      and prs_opened = 0 and prs_merged = 0 and prs_merged_feat = 0 and prs_merged_fix = 0
      and prs_merged_refactor = 0 and prs_merged_perf = 0 and prs_merged_test = 0
      and prs_merged_docs = 0 and prs_merged_chore = 0 and prs_merged_other = 0
      and reviews_substantive = 0 and reviews_approval_only = 0 and first_responses = 0
      and issues_closed = 0 and issues_closed_weighted = 0
  `);
}

async function writeAreaPersons(
  tx: Tx,
  runId: string,
  pairs: RunOwnership['areaPersons'],
): Promise<void> {
  await tx
    .update(runAreaPersonStats)
    .set({ survivingLines: 0, survivingShare: 0 })
    .where(eq(runAreaPersonStats.runId, runId));
  for await (const batch of batched(pairs, BATCH)) {
    await tx
      .insert(runAreaPersonStats)
      .values(
        batch.map((pair) => ({
          runId,
          ...pair,
          linesAddedEffective: 0,
          linesDeletedEffective: 0,
          commits: 0,
          prsMerged: 0,
        })),
      )
      .onConflictDoUpdate({
        target: [runAreaPersonStats.runId, runAreaPersonStats.areaId, runAreaPersonStats.personId],
        set: {
          survivingLines: sql`excluded.surviving_lines`,
          survivingShare: sql`excluded.surviving_share`,
        },
      });
  }
  await tx.execute(sql`
    delete from run_area_person_stats where run_id = ${runId}::uuid
      and surviving_lines = 0 and lines_added_effective = 0 and lines_deleted_effective = 0
      and commits = 0 and prs_merged = 0
  `);
}
