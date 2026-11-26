import { sha256Hex } from '@shiplog/core';
import type { Db } from '@shiplog/db';
import * as schema from '@shiplog/db/schema';
import { getTableName, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

/** Base-fact tables a pipeline run writes (everything except the run lifecycle tables). */
const FACT_TABLES: PgTable[] = [
  schema.repos,
  schema.repoNames,
  schema.people,
  schema.emailResolutions,
  schema.personAliases,
  schema.commits,
  schema.commitAuthors,
  schema.fileChanges,
  schema.blobStats,
  schema.pullRequests,
  schema.prReviews,
  schema.prFiles,
  schema.prCommits,
  schema.prIssueLinks,
  schema.issues,
  schema.httpEtags,
];

// Columns that legitimately differ between two runs over identical input.
const RUN_SPECIFIC = new Set(['ingested_run_id', 'current_run_id']);
// Surrogate people ids depend on how many inserts (and conflicting upserts) came before, so they
// are compared through the person's natural key instead.
const PERSON_ID_COLUMNS = new Set([
  'author_person_id',
  'merged_by_person_id',
  'first_responder_person_id',
  'reviewer_person_id',
  'person_id',
]);
// `person_aliases.source` records the strongest evidence used; a second run answers from the
// email cache instead of the API, which is the same identity with a different label.
const PROVENANCE = new Set(['person_aliases.source']);
// Set by the database's own clock, not by the injected one.
const DB_CLOCK = new Set(['people.created_at']);

/**
 * A digest per fact table: every row as JSON in a stable order, minus run-specific columns. Two
 * digests are equal when the tables hold identical contents.
 */
export async function checksumTables(db: Db): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const peopleRows = await db.execute<{ id: string; key: string }>(
    sql`select id::text as id, coalesce('gh:' || github_user_id, 'unlinked:' || unlinked_key) as key from people`,
  );
  const naturalKey = new Map(peopleRows.map((row) => [String(row.id), row.key]));
  for (const table of FACT_TABLES) {
    const name = getTableName(table);
    const rows = await db.execute<Record<string, unknown>>(
      sql`select * from ${table} order by 1, 2, 3`.inlineParams(),
    );
    const normalized = rows
      .map((row) =>
        JSON.stringify(
          Object.fromEntries(
            Object.entries(row)
              .filter(
                ([k]) =>
                  !RUN_SPECIFIC.has(k) &&
                  !PROVENANCE.has(`${name}.${k}`) &&
                  !DB_CLOCK.has(`${name}.${k}`),
              )
              .filter(([k]) => !(name === 'people' && k === 'id'))
              .map(([k, v]) => [
                k,
                PERSON_ID_COLUMNS.has(k) && v !== null ? naturalKey.get(String(v)) : v,
              ]),
          ),
        ),
      )
      .sort();
    out[name] = sha256Hex(normalized.join('\n'));
  }
  return out;
}
