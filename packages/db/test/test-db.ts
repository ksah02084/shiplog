import { count, eq, getTableName, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../src/client';
import * as schema from '../src/schema';
import {
  buildBlameFile,
  buildBlameSegment,
  buildBlobStats,
  buildCommit,
  buildCommitAuthor,
  buildEmailResolution,
  buildFileChange,
  buildHttpEtag,
  buildIssue,
  buildLlmCache,
  buildPerson,
  buildPersonAlias,
  buildPrCommit,
  buildPrFile,
  buildPrIssueLink,
  buildPrReview,
  buildPrSummary,
  buildPullRequest,
  buildRepo,
  buildRepoName,
  buildRun,
  buildRunArea,
  buildRunAreaPersonStats,
  buildRunAreaPersonWeekly,
  buildRunEvent,
  buildRunFeatureCluster,
  buildRunFile,
  buildRunPersonNarrative,
  buildRunPersonStats,
  buildRunPersonWeekly,
  buildRunPr,
  buildRunPrCredit,
  buildRunRepoStats,
  fakeSha,
} from '../src/testing';

/** Walks an error's cause chain for a Postgres error code (drizzle wraps driver errors). */
export function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  while (typeof current === 'object' && current !== null) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export const UNIQUE_VIOLATION = '23505';
export const CHECK_VIOLATION = '23514';

/** Names of all tables in the public schema. */
export async function listTables(db: Db): Promise<string[]> {
  const rows = await db.execute<{ name: string }>(
    sql`select tablename as name from pg_tables where schemaname = 'public' order by 1`,
  );
  return rows.map((row) => row.name);
}

export async function countRows(db: Db, table: PgTable): Promise<number> {
  const [row] = await db.select({ n: count() }).from(table);
  return row?.n ?? 0;
}

/** Tables reachable from `repos` by cascade (directly, or through `runs`/`commits`/`blame_files`). */
export const REPO_SCOPED_TABLES: PgTable[] = [
  schema.repoNames,
  schema.runs,
  schema.personAliases,
  schema.commits,
  schema.commitAuthors,
  schema.fileChanges,
  schema.blobStats,
  schema.blameFiles,
  schema.blameSegments,
  schema.pullRequests,
  schema.prReviews,
  schema.prFiles,
  schema.prCommits,
  schema.prIssueLinks,
  schema.issues,
  schema.prSummaries,
  schema.llmCache,
];

/** Tables keyed by `run_id` that cascade from `runs`. */
export const RUN_SCOPED_TABLES: PgTable[] = [
  schema.runEvents,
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
  schema.runPersonNarratives,
];

/** Cross-repo tables that survive repo deletion. */
export const GLOBAL_TABLES: PgTable[] = [
  schema.repos,
  schema.people,
  schema.emailResolutions,
  schema.httpEtags,
];

export const ALL_TABLES: PgTable[] = [
  ...GLOBAL_TABLES,
  ...REPO_SCOPED_TABLES,
  ...RUN_SCOPED_TABLES,
];

export function tableNames(tables: PgTable[]): string[] {
  return tables.map((table) => getTableName(table));
}

/** Inserts one row into every table, wired together. Returns the ids for assertions. */
export async function seedEverything(db: Db) {
  const [repo] = await db
    .insert(schema.repos)
    .values(buildRepo({ classifyPathsHash: 'seed-paths-hash' }))
    .returning();
  if (!repo) throw new Error('repo insert failed');
  const repoId = repo.id;
  const [run] = await db
    .insert(schema.runs)
    .values(buildRun({ repoId, status: 'ready' }))
    .returning();
  if (!run) throw new Error('run insert failed');
  const runId = run.id;
  await db.update(schema.repos).set({ currentRunId: runId }).where(eq(schema.repos.id, repoId));

  const [person] = await db.insert(schema.people).values(buildPerson()).returning();
  if (!person) throw new Error('person insert failed');
  const personId = person.id;
  // An unlinked person that was merged into `person` (identity upgrade).
  await db.insert(schema.people).values(
    buildPerson({
      kind: 'unlinked',
      githubUserId: null,
      login: null,
      unlinkedKey: 'seed-merged-key',
      mergedIntoPersonId: personId,
    }),
  );
  const commit = buildCommit({ repoId, ingestedRunId: runId });
  const prNumber = 1;
  const blame = buildBlameFile({ repoId });

  await db.insert(schema.repoNames).values(buildRepoName({ repoId }));
  await db.insert(schema.emailResolutions).values(buildEmailResolution());
  await db.insert(schema.httpEtags).values(buildHttpEtag());
  await db.insert(schema.personAliases).values(buildPersonAlias({ repoId, personId }));
  await db.insert(schema.commits).values(commit);
  await db.insert(schema.commitAuthors).values(buildCommitAuthor({ repoId, sha: commit.sha }));
  await db.insert(schema.fileChanges).values(buildFileChange({ repoId, sha: commit.sha }));
  await db.insert(schema.blobStats).values(buildBlobStats({ repoId }));
  await db.insert(schema.blameFiles).values(blame);
  await db.insert(schema.blameSegments).values(
    buildBlameSegment({
      repoId,
      path: blame.path,
      blobSha: blame.blobSha,
      blameVersion: blame.blameVersion,
    }),
  );
  await db
    .insert(schema.pullRequests)
    .values(buildPullRequest({ repoId, number: prNumber, authorPersonId: personId }));
  await db.insert(schema.prReviews).values(buildPrReview({ repoId, prNumber }));
  await db.insert(schema.prFiles).values(buildPrFile({ repoId, prNumber }));
  await db.insert(schema.prCommits).values(buildPrCommit({ repoId, prNumber, sha: fakeSha() }));
  await db.insert(schema.prIssueLinks).values(buildPrIssueLink({ repoId, prNumber }));
  await db.insert(schema.issues).values(buildIssue({ repoId }));
  await db.insert(schema.prSummaries).values(buildPrSummary({ repoId, prNumber }));
  await db.insert(schema.llmCache).values(buildLlmCache({ repoId }));

  await db.insert(schema.runEvents).values(buildRunEvent({ runId }));
  await db.insert(schema.runRepoStats).values(buildRunRepoStats({ runId }));
  await db.insert(schema.runRepoWeekly).values({ runId, week: '2026-01-05', commits: 1 });
  await db.insert(schema.runFiles).values(buildRunFile({ runId }));
  await db.insert(schema.runAreas).values(buildRunArea({ runId }));
  await db.insert(schema.runAreaPersonStats).values(buildRunAreaPersonStats({ runId, personId }));
  await db.insert(schema.runAreaPersonWeekly).values(buildRunAreaPersonWeekly({ runId, personId }));
  await db.insert(schema.runPersonStats).values(buildRunPersonStats({ runId, personId }));
  await db.insert(schema.runPersonWeekly).values(buildRunPersonWeekly({ runId, personId }));
  await db.insert(schema.runPrs).values(buildRunPr({ runId, prNumber }));
  await db.insert(schema.runPrCredits).values(buildRunPrCredit({ runId, personId, prNumber }));
  await db.insert(schema.runFeatureClusters).values(buildRunFeatureCluster({ runId }));
  await db.insert(schema.runPersonNarratives).values(buildRunPersonNarrative({ runId, personId }));
  return { repoId, runId, personId };
}
