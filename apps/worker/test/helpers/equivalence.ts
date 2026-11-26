import type { Db } from '@shiplog/db';
import { sql } from 'drizzle-orm';
import { readRunTablesForGolden } from './run-tables';

type Row = Record<string, unknown>;

/** Columns that record bookkeeping, not the repository: they differ between equal states. */
const IGNORED_COLUMNS = new Set([
  'id', // surrogate keys (run_feature_clusters)
  'run_id',
  'ingested_run_id',
  'current_run_id',
  'created_at',
  'updated_at',
  'checked_at',
  'expires_at',
  'computed_at',
  'duration_ms',
  'details_fetched_at',
  'github_synced_at',
]);

/** Columns holding a `people.id`; compared through the person's natural key instead. */
const PERSON_COLUMNS = new Set([
  'person_id',
  'author_person_id',
  'merged_by_person_id',
  'first_responder_person_id',
  'reviewer_person_id',
  'top_owner_person_id',
]);

/** Provenance that legitimately differs between a fresh run and one answered from caches. */
const IGNORED_BY_TABLE = new Set(['person_aliases.source']);

/** Tables compared as base facts, with the columns that order their rows. */
const FACT_TABLES = [
  'commits',
  'commit_authors',
  'file_changes',
  'person_aliases',
  'pull_requests',
  'pr_reviews',
  'pr_files',
  'pr_commits',
  'pr_issue_links',
  'issues',
  'blame_files',
  'blame_segments',
] as const;

export interface Snapshot {
  /** Every `run_*` table of the live run, person ids as natural keys. */
  run: Record<string, Row[]>;
  /** Base facts of the repository. */
  facts: Record<string, Row[]>;
}

async function readBlobStats(db: Db, repoId: number): Promise<Row[]> {
  const rows = await db.execute<{ row: Row }>(
    sql`select to_jsonb(t) as row from blob_stats t where t.repo_id = ${repoId}`,
  );
  return rows.map(({ row }) => row).sort(order);
}

async function naturalKeys(db: Db): Promise<Map<number, string>> {
  const rows = await db.execute<{ id: string; key: string }>(
    sql`select id::text as id, coalesce('gh:' || github_user_id, 'unlinked:' || unlinked_key) as key from people`,
  );
  return new Map(rows.map((row) => [Number(row.id), row.key]));
}

const order = (a: Row, b: Row): number => {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

function normalize(table: string, row: Row, keys: ReadonlyMap<number, string>): Row {
  return Object.fromEntries(
    Object.entries(row)
      .filter(
        ([column]) => !IGNORED_COLUMNS.has(column) && !IGNORED_BY_TABLE.has(`${table}.${column}`),
      )
      .map(([column, value]) => [
        column,
        PERSON_COLUMNS.has(column) && typeof value === 'number' ? keys.get(value) : value,
      ]),
  );
}

/**
 * The live run's tables and the repository's base facts in a form that does not depend on database
 * ids, insertion order or bookkeeping timestamps. Two databases that hold the same analysis give
 * equal snapshots; a difference names the table and the row.
 */
export async function readSnapshot(db: Db, repoId: number, runId: string): Promise<Snapshot> {
  const keys = await naturalKeys(db);
  const golden = await readRunTablesForGolden(db, runId);
  const run = Object.fromEntries(
    Object.entries(golden).map(([name, rows]) => [
      name,
      rows.map((row) => normalize(name, row, keys)).sort(order),
    ]),
  );
  const facts: Record<string, Row[]> = {};
  for (const table of FACT_TABLES) {
    const rows = await db.execute<{ row: Row }>(
      sql`select to_jsonb(t) as row from ${sql.identifier(table)} t where t.repo_id = ${repoId}`,
    );
    facts[table] = rows.map(({ row }) => normalize(table, row, keys)).sort(order);
  }
  // People the repository's aliases point to (others, stale unlinked rows, are not facts of it).
  const people = await db.execute<{ row: Row }>(sql`
    select to_jsonb(p) as row from people p
    where p.id in (select person_id from person_aliases where repo_id = ${repoId})`);
  // `blob_stats` is a cache keyed by blob content: rows of blobs that left HEAD stay, which is
  // why it is compared as "every row a fresh analysis has is there, with the same values".
  facts.blob_stats = await readBlobStats(db, repoId);
  // An unlinked person keeps the display name of whoever stored them first (DATA_MODEL §3), so
  // only linked people are compared by name.
  facts.people = people
    .map(({ row }) => ({
      person_key: keys.get(Number(row.id)),
      kind: row.kind,
      github_user_id: row.github_user_id,
      login: row.login,
      display_name: row.github_user_id === null ? null : row.display_name,
    }))
    .sort(order);
  const [repo] = await db.execute<{ row: Row }>(sql`
    select to_jsonb(r) as row from repos r where r.id = ${repoId}`);
  const {
    last_analyzed_sha,
    prs_cursor,
    classifier_version,
    sweep_version,
    gitattributes_hash,
    mailmap_hash,
    blame_ignore_hash,
    classify_paths_hash,
  } = (repo?.row ?? {}) as Row;
  facts.repo = [
    {
      last_analyzed_sha,
      prs_cursor,
      classifier_version,
      sweep_version,
      gitattributes_hash,
      mailmap_hash,
      blame_ignore_hash,
      classify_paths_hash,
    },
  ];
  return { run, facts };
}

/**
 * Names of the tables (run and fact) whose rows differ, for a readable failure. `a` is the
 * incremental state and `b` the fresh one: the blob cache of `a` may hold more rows than `b`'s.
 */
export function differingTables(a: Snapshot, b: Snapshot): string[] {
  const differs = (x: Record<string, Row[]>, y: Record<string, Row[]>) =>
    [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(
      (name) => JSON.stringify(x[name]) !== JSON.stringify(y[name]),
    );
  const blobs = new Set((a.facts.blob_stats ?? []).map((row) => JSON.stringify(row)));
  const blobsMissing = (b.facts.blob_stats ?? []).some((row) => !blobs.has(JSON.stringify(row)));
  const factsA = { ...a.facts, blob_stats: [] };
  const factsB = { ...b.facts, blob_stats: [] };
  return [
    ...differs(a.run, b.run),
    ...differs(factsA, factsB).map((n) => `facts.${n}`),
    ...(blobsMissing ? ['facts.blob_stats'] : []),
  ];
}
