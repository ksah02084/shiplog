import type { CommitFacts } from '@shiplog/core';
import { batched } from '@shiplog/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { blobStats, commitAuthors, commits, fileChanges } from '../schema';

/** Rows per INSERT statement; keeps every statement well under Postgres' 65,535 parameters. */
const ROWS_PER_STATEMENT = 1000;
const REVERT_BATCH_SIZE = 500;

export interface CommitBatchInput {
  repoId: number;
  /** The run that scans these commits; `sweepStaleCommits` later removes rows from other runs. */
  runId: string;
  classifierVersion: number;
  commits: readonly CommitFacts[];
}

/**
 * Upserts scanned commits with their authors and file changes in one transaction (ADR 0010).
 * Idempotent: a commit that already exists is updated, and its author and file rows are replaced
 * by the incoming ones. `is_first_parent`, `reverts_sha` are reset here and set by later passes;
 * `pr_number` is owned by `linkCommitsToPrs`.
 */
export async function writeCommitBatch(db: Db, input: CommitBatchInput): Promise<void> {
  const { repoId, runId, classifierVersion } = input;
  if (input.commits.length === 0) return;
  await db.transaction(async (tx) => {
    for await (const chunk of batched(input.commits, ROWS_PER_STATEMENT)) {
      await tx
        .insert(commits)
        .values(
          chunk.map((c) => ({
            repoId,
            sha: c.sha,
            authorEmailHmac: c.authorEmailHmac,
            authorName: c.authorName,
            committerEmailHmac: c.committerEmailHmac,
            authoredAt: c.authoredAt,
            committedAt: c.committedAt,
            subject: c.subject,
            convType: c.convType,
            convScope: c.convScope,
            isFirstParent: false,
            filesChanged: c.filesChanged,
            additionsRaw: c.additionsRaw,
            deletionsRaw: c.deletionsRaw,
            isSweep: c.isSweep,
            sweepReason: c.sweepReason,
            revertsSha: null,
            ingestedRunId: runId,
          })),
        )
        .onConflictDoUpdate({
          target: [commits.repoId, commits.sha],
          set: {
            authorEmailHmac: sql`excluded.author_email_hmac`,
            authorName: sql`excluded.author_name`,
            committerEmailHmac: sql`excluded.committer_email_hmac`,
            authoredAt: sql`excluded.authored_at`,
            committedAt: sql`excluded.committed_at`,
            subject: sql`excluded.subject`,
            convType: sql`excluded.conv_type`,
            convScope: sql`excluded.conv_scope`,
            isFirstParent: sql`excluded.is_first_parent`,
            filesChanged: sql`excluded.files_changed`,
            additionsRaw: sql`excluded.additions_raw`,
            deletionsRaw: sql`excluded.deletions_raw`,
            isSweep: sql`excluded.is_sweep`,
            sweepReason: sql`excluded.sweep_reason`,
            revertsSha: sql`excluded.reverts_sha`,
            ingestedRunId: sql`excluded.ingested_run_id`,
          },
        });
    }

    const shas = input.commits.map((c) => c.sha);
    await tx
      .delete(commitAuthors)
      .where(and(eq(commitAuthors.repoId, repoId), inArray(commitAuthors.sha, shas)));
    await tx
      .delete(fileChanges)
      .where(and(eq(fileChanges.repoId, repoId), inArray(fileChanges.sha, shas)));

    const authors = input.commits.flatMap((c) =>
      c.authors.map((a) => ({
        repoId,
        sha: c.sha,
        emailHmac: a.emailHmac,
        role: a.role,
        name: a.name,
      })),
    );
    for await (const chunk of batched(authors, ROWS_PER_STATEMENT)) {
      await tx.insert(commitAuthors).values(chunk);
    }
    const files = input.commits.flatMap((c) =>
      c.files.map((f) => ({
        repoId,
        sha: c.sha,
        path: f.path,
        oldPath: f.oldPath,
        additions: f.additions,
        deletions: f.deletions,
        fileClass: f.fileClass,
        isOutlier: f.isOutlier,
        classifierVersion,
      })),
    );
    for await (const chunk of batched(files, ROWS_PER_STATEMENT)) {
      await tx.insert(fileChanges).values(chunk);
    }
  });
}

/** Flags commits on the default branch's first-parent chain (`is_first_parent`). */
export async function markFirstParent(
  db: Db,
  input: { repoId: number; shas: readonly string[] },
): Promise<void> {
  if (input.shas.length === 0) return;
  await db
    .update(commits)
    .set({ isFirstParent: true })
    .where(and(eq(commits.repoId, input.repoId), inArray(commits.sha, [...input.shas])));
}

/**
 * Deletes commits that no scan of `runId` touched (cascades to authors and file changes). After a
 * full scan these are commits no longer reachable from HEAD (force-push) or beyond `MAX_COMMITS`.
 * Returns how many were removed.
 */
export async function sweepStaleCommits(
  db: Db,
  input: { repoId: number; runId: string },
): Promise<number> {
  const result = await db.execute(
    sql`delete from commits where repo_id = ${input.repoId} and ingested_run_id <> ${input.runId}::uuid`,
  );
  return result.count;
}

const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Stores `reverts_sha` for commits whose message says `This reverts commit <sha>` (METRICS §7.5).
 * `reverts` maps a reverting commit to the shas it names, possibly abbreviated; a name counts when
 * it identifies exactly one stored commit, and the first such name wins. A full sha is matched by
 * equality and an abbreviation by the range `sha >= p and sha < p || 'g'` (hex digits sort below
 * `g`), so the primary key index serves both.
 */
export async function linkRevertedCommits(
  db: Db,
  input: { repoId: number; reverts: ReadonlyMap<string, readonly string[]> },
): Promise<void> {
  const pairs = [...input.reverts].flatMap(([sha, targets]) =>
    targets.map((prefix, order) => ({ sha, prefix, order })),
  );
  for await (const batch of batched(pairs, REVERT_BATCH_SIZE)) {
    const values = sql.join(
      batch.map(
        (p) =>
          sql`(${p.sha}::text, ${p.prefix}::text, ${p.order}::int, ${FULL_SHA_RE.test(p.prefix)}::boolean)`,
      ),
      sql`, `,
    );
    // Each branch is a plain index lookup; CASE evaluates only the one that applies.
    await db.execute(sql`
      update commits c set reverts_sha = r.target
      from (
        select distinct on (x.sha) x.sha, x.target
        from (
          select v.sha, v.ord,
            case when v.is_full then
              (select min(t.sha) from commits t
                where t.repo_id = ${input.repoId} and t.sha = v.prefix and t.sha <> v.sha
                having count(*) = 1)
            else
              (select min(t.sha) from commits t
                where t.repo_id = ${input.repoId}
                  and t.sha >= v.prefix and t.sha < v.prefix || 'g' and t.sha <> v.sha
                having count(*) = 1)
            end as target
          from (values ${values}) as v(sha, prefix, ord, is_full)
        ) x
        where x.target is not null
        order by x.sha, x.ord
      ) r
      where c.repo_id = ${input.repoId} and c.sha = r.sha
    `);
  }
}

export interface BlobStatsInput {
  blobSha: string;
  lineCount: number | null;
  byteSize: number;
  isBinary: boolean;
  hasGeneratedMarker: boolean;
}

/** Caches facts about HEAD blobs; a blob's content never changes, so existing rows are kept. */
export async function writeBlobStats(
  db: Db,
  input: { repoId: number; blobs: readonly BlobStatsInput[] },
): Promise<void> {
  for await (const chunk of batched(input.blobs, ROWS_PER_STATEMENT)) {
    await db
      .insert(blobStats)
      .values(chunk.map((blob) => ({ repoId: input.repoId, ...blob })))
      .onConflictDoNothing();
  }
}

/**
 * Makes `is_first_parent` match the first-parent chain `chain` (shas in any order; merges and
 * commits that are not stored are ignored). Only rows that differ are written, so a refresh that
 * changed nothing writes nothing, and a chain that moved (a merge that made an old head a second
 * parent) clears the flags it no longer has. Returns how many rows were updated.
 */
export async function syncFirstParent(
  db: Db,
  input: { repoId: number; chain: ReadonlySet<string> },
): Promise<number> {
  const marked = await db
    .select({ sha: commits.sha })
    .from(commits)
    .where(and(eq(commits.repoId, input.repoId), eq(commits.isFirstParent, true)));
  const current = new Set(marked.map((row) => row.sha));
  const clear = [...current].filter((sha) => !input.chain.has(sha));
  const set = [...input.chain].filter((sha) => !current.has(sha));
  let updated = 0;
  for await (const shas of batched(clear, ROWS_PER_STATEMENT)) {
    const result = await db
      .update(commits)
      .set({ isFirstParent: false })
      .where(and(eq(commits.repoId, input.repoId), inArray(commits.sha, shas)));
    updated += result.count;
  }
  for await (const shas of batched(set, ROWS_PER_STATEMENT)) {
    const result = await db
      .update(commits)
      .set({ isFirstParent: true })
      .where(
        and(
          eq(commits.repoId, input.repoId),
          eq(commits.isFirstParent, false),
          inArray(commits.sha, shas),
        ),
      );
    updated += result.count;
  }
  return updated;
}

/** Forgets every stored revert link, before `linkRevertedCommits` derives them again. */
export async function clearRevertLinks(db: Db, input: { repoId: number }): Promise<number> {
  const result = await db.execute(
    sql`update commits set reverts_sha = null where repo_id = ${input.repoId} and reverts_sha is not null`,
  );
  return result.count;
}

/** Every stored non-merge commit sha of the repository, ascending. */
export async function getStoredCommitShas(db: Db, repoId: number): Promise<string[]> {
  const rows = await db
    .select({ sha: commits.sha })
    .from(commits)
    .where(eq(commits.repoId, repoId))
    .orderBy(commits.sha);
  return rows.map((row) => row.sha);
}

/** Deletes the given commits (their authors and file changes cascade). Returns how many went. */
export async function deleteCommits(
  db: Db,
  input: { repoId: number; shas: readonly string[] },
): Promise<number> {
  let deleted = 0;
  for await (const shas of batched(input.shas, ROWS_PER_STATEMENT)) {
    const rows = await db
      .delete(commits)
      .where(and(eq(commits.repoId, input.repoId), inArray(commits.sha, shas)))
      .returning({ sha: commits.sha });
    deleted += rows.length;
  }
  return deleted;
}

/** One commit whose HEAD-dependent facts changed (`reclassifyCommit`). */
export interface ReclassifiedCommit {
  sha: string;
  isSweep: boolean;
  sweepReason: string | null;
  /** Only the file changes whose class or outlier flag changed. */
  files: readonly { path: string; fileClass: string; isOutlier: boolean }[];
}

/**
 * Writes the result of a reclassification in one transaction: new sweep verdicts on `commits`
 * and new classes and outlier flags on `file_changes`. Callers pass only what changed.
 */
export async function writeReclassification(
  db: Db,
  input: { repoId: number; commits: readonly ReclassifiedCommit[] },
): Promise<void> {
  const { repoId } = input;
  if (input.commits.length === 0) return;
  await db.transaction(async (tx) => {
    const verdicts = input.commits;
    for await (const chunk of batched(verdicts, ROWS_PER_STATEMENT)) {
      const values = sql.join(
        chunk.map((c) => sql`(${c.sha}::text, ${c.isSweep}::boolean, ${c.sweepReason}::text)`),
        sql`, `,
      );
      await tx.execute(sql`
        update commits c set is_sweep = v.is_sweep, sweep_reason = v.sweep_reason
        from (values ${values}) as v(sha, is_sweep, sweep_reason)
        where c.repo_id = ${repoId} and c.sha = v.sha
          and (c.is_sweep is distinct from v.is_sweep or c.sweep_reason is distinct from v.sweep_reason)
      `);
    }
    const files = input.commits.flatMap((c) => c.files.map((f) => ({ sha: c.sha, ...f })));
    for await (const chunk of batched(files, ROWS_PER_STATEMENT)) {
      const values = sql.join(
        chunk.map(
          (f) =>
            sql`(${f.sha}::text, ${f.path}::text, ${f.fileClass}::file_class, ${f.isOutlier}::boolean)`,
        ),
        sql`, `,
      );
      await tx.execute(sql`
        update file_changes f set file_class = v.file_class, is_outlier = v.is_outlier
        from (values ${values}) as v(sha, path, file_class, is_outlier)
        where f.repo_id = ${repoId} and f.sha = v.sha and f.path = v.path
      `);
    }
  });
}

/** Stamps every `file_changes` row of the repository with the classifier version now in force. */
export async function stampClassifierVersion(
  db: Db,
  input: { repoId: number; classifierVersion: number },
): Promise<void> {
  await db.execute(sql`
    update file_changes set classifier_version = ${input.classifierVersion}
    where repo_id = ${input.repoId} and classifier_version <> ${input.classifierVersion}
  `);
}
