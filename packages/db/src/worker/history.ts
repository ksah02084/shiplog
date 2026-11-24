import { batched, type StoredCommit } from '@shiplog/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { commits, fileChanges } from '../schema';

const PAGE = 500;

/** How many non-merge commits are stored for the repository. */
export async function countStoredCommits(db: Db, repoId: number): Promise<number> {
  const [row] = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from commits where repo_id = ${repoId}`,
  );
  return row?.n ?? 0;
}

/**
 * Commit shas stored for the repository whose HEAD-dependent facts may change when the HEAD
 * context changes, ascending, in pages (`after` is the last sha of the previous page):
 *  - `ignoreRevs`: commits that are, or were, sweeps because `.git-blame-ignore-revs` named them
 *    (`sweep_reason = 'blame_ignore_revs'`), plus the shas now listed;
 *  - `paths`: commits with a file change whose class is `generated` or `binary` (it may be no
 *    longer) or whose path is one of `paths` (it may now be).
 * A file only changes class when its path enters or leaves those sets, which is why that is all
 * a reclassification has to look at.
 */
export async function listReclassifyCandidates(
  db: Db,
  input: {
    repoId: number;
    after: string | null;
    ignoreRevs: readonly string[] | null;
    paths: readonly string[] | null;
  },
): Promise<string[]> {
  const conditions = [];
  if (input.ignoreRevs !== null) {
    conditions.push(sql`c.sweep_reason = 'blame_ignore_revs'`);
    if (input.ignoreRevs.length > 0) {
      conditions.push(sql`c.sha in ${jsonTexts(input.ignoreRevs)}`);
    }
  }
  if (input.paths !== null) {
    conditions.push(sql`exists (
      select 1 from file_changes f
      where f.repo_id = c.repo_id and f.sha = c.sha
        and (f.file_class in ('generated', 'binary')
          ${input.paths.length > 0 ? sql`or f.path in ${jsonTexts(input.paths)}` : sql``}))`);
  }
  if (conditions.length === 0) return [];
  const rows = await db.execute<{ sha: string }>(sql`
    select c.sha from commits c
    where c.repo_id = ${input.repoId}
      ${input.after === null ? sql`` : sql`and c.sha > ${input.after}`}
      and (${sql.join(conditions, sql` or `)})
    order by c.sha limit ${PAGE}
  `);
  return rows.map((row) => row.sha);
}

/** Every stored sha in pages, ascending, for a reclassification of the whole history. */
export async function listAllCommitShas(
  db: Db,
  input: { repoId: number; after: string | null },
): Promise<string[]> {
  const rows = await db
    .select({ sha: commits.sha })
    .from(commits)
    .where(
      and(
        eq(commits.repoId, input.repoId),
        input.after === null ? undefined : sql`${commits.sha} > ${input.after}`,
      ),
    )
    .orderBy(commits.sha)
    .limit(PAGE);
  return rows.map((row) => row.sha);
}

/** A stored commit as `reclassifyCommit` reads it, with what is stored now for comparison. */
export interface StoredCommitFacts extends StoredCommit {
  isSweep: boolean;
  sweepReason: string | null;
  files: (StoredCommit['files'][number] & { fileClass: string; isOutlier: boolean })[];
}

/** The commits with their file changes, for a reclassification. */
export async function getStoredCommits(
  db: Db,
  input: { repoId: number; shas: readonly string[] },
): Promise<StoredCommitFacts[]> {
  const out: StoredCommitFacts[] = [];
  for await (const shas of batched(input.shas, PAGE)) {
    const heads = await db
      .select({
        sha: commits.sha,
        subject: commits.subject,
        isSweep: commits.isSweep,
        sweepReason: commits.sweepReason,
      })
      .from(commits)
      .where(and(eq(commits.repoId, input.repoId), inArray(commits.sha, shas)))
      .orderBy(commits.sha);
    const files = await db
      .select({
        sha: fileChanges.sha,
        path: fileChanges.path,
        oldPath: fileChanges.oldPath,
        additions: fileChanges.additions,
        deletions: fileChanges.deletions,
        fileClass: fileChanges.fileClass,
        isOutlier: fileChanges.isOutlier,
      })
      .from(fileChanges)
      .where(and(eq(fileChanges.repoId, input.repoId), inArray(fileChanges.sha, shas)))
      .orderBy(fileChanges.sha, fileChanges.path);
    const bySha = new Map<string, StoredCommitFacts['files']>();
    for (const { sha, ...file } of files) {
      const list = bySha.get(sha) ?? [];
      list.push(file);
      bySha.set(sha, list);
    }
    for (const head of heads) out.push({ ...head, files: bySha.get(head.sha) ?? [] });
  }
  return out;
}

/** Distinct commit shas that blame segments point to but that are not stored commits. */
export async function getUnstoredBlamedShas(db: Db, repoId: number): Promise<string[]> {
  const rows = await db.execute<{ sha: string }>(sql`
    select distinct s.commit_sha as sha from blame_segments s
    where s.repo_id = ${repoId}
      and not exists (select 1 from commits c where c.repo_id = s.repo_id and c.sha = s.commit_sha)
  `);
  return rows.map((row) => row.sha);
}

/** A list of strings as one bound parameter, however long (a query has at most 65,535). */
function jsonTexts(values: readonly string[]) {
  return sql`(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;
}
