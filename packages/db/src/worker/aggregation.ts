import {
  type FileClass,
  getOrCreate,
  type IssueInput,
  type PrCreditEvidence,
  type RenameEvent,
  type RevertEdge,
  type ReviewPair,
} from '@shiplog/core';
import { and, asc, eq, gt, inArray, lte, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../client';
import {
  commitAuthors,
  commits,
  fileChanges,
  issues,
  personAliases,
  prFiles,
  prIssueLinks,
  pullRequests,
} from '../schema';

// Inputs of the `aggregating` stage (METRICS §3-§8). Everything is read in bounded pages or as
// small aggregates, never as whole `file_changes`.

const COMMIT_PAGE = 500;
const PR_FILE_PAGE = 5000;

/** `updated_at_gh <= github_synced_at` (ARCHITECTURE §5); no bound when the run never synced. */
const syncedBound = (syncedAt: Date | null): SQL =>
  syncedAt === null ? sql`'infinity'::timestamptz` : sql`${syncedAt.toISOString()}::timestamptz`;

const toNumber = (value: unknown): number => Number(value);
const toNullableMs = (value: unknown): number | null => (value === null ? null : Number(value));

export interface CommitFileRow {
  path: string;
  oldPath: string | null;
  additions: number | null;
  deletions: number | null;
  fileClass: FileClass;
  isOutlier: boolean;
}

interface CommitHead {
  sha: string;
  authoredAt: Date;
  isSweep: boolean;
  prNumber: number | null;
  subject: string;
}

interface PrFileRow {
  prNumber: number;
  path: string;
  additions: number;
  deletions: number;
}

export interface CommitRow {
  sha: string;
  authoredAt: Date;
  isSweep: boolean;
  prNumber: number | null;
  subject: string;
  /** Persons of the git author and the trailer co-authors, resolved through `person_aliases`. */
  authorPersonIds: number[];
  files: CommitFileRow[];
}

/**
 * Persons of the git author and the trailer co-authors of each commit, resolved through
 * `person_aliases` (METRICS §2.2); commits without any resolved author are absent.
 */
export async function readCommitAuthors(
  db: Db,
  repoId: number,
  shas: readonly string[],
): Promise<Map<string, number[]>> {
  const rows = await db
    .select({ sha: commitAuthors.sha, personId: personAliases.personId })
    .from(commitAuthors)
    .innerJoin(
      personAliases,
      and(
        eq(personAliases.repoId, commitAuthors.repoId),
        eq(personAliases.emailHmac, commitAuthors.emailHmac),
      ),
    )
    .where(and(eq(commitAuthors.repoId, repoId), inArray(commitAuthors.sha, shas)))
    .orderBy(asc(commitAuthors.sha), asc(personAliases.personId));
  const authors = new Map<string, number[]>();
  for (const row of rows) getOrCreate(authors, row.sha, () => []).push(row.personId);
  return authors;
}

/**
 * Pages through the repository's commits in chronological order (`authored_at`, then sha), each
 * with its credited persons and file changes. Emails never leave the database: authors are joined
 * to people through `person_aliases` (METRICS §2.2).
 */
export async function* streamCommits(
  db: Db,
  input: { repoId: number; pageSize?: number },
): AsyncGenerator<CommitRow[]> {
  const pageSize = input.pageSize ?? COMMIT_PAGE;
  let cursor: { at: Date; sha: string } | null = null;
  for (;;) {
    const after: SQL | undefined = cursor
      ? sql`${commits.authoredAt} >= ${cursor.at.toISOString()}::timestamptz and (${commits.authoredAt}, ${commits.sha}) > (${cursor.at.toISOString()}::timestamptz, ${cursor.sha})`
      : undefined;
    const page: CommitHead[] = await db
      .select({
        sha: commits.sha,
        authoredAt: commits.authoredAt,
        isSweep: commits.isSweep,
        prNumber: commits.prNumber,
        subject: commits.subject,
      })
      .from(commits)
      .where(and(eq(commits.repoId, input.repoId), after))
      .orderBy(asc(commits.authoredAt), asc(commits.sha))
      .limit(pageSize);
    if (page.length === 0) return;
    const shas = page.map((commit) => commit.sha);
    const authors = await readCommitAuthors(db, input.repoId, shas);
    const fileRows = await db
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
      .orderBy(asc(fileChanges.sha), asc(fileChanges.path));

    const files = new Map<string, CommitFileRow[]>();
    for (const { sha, ...file } of fileRows) getOrCreate(files, sha, () => []).push(file);
    yield page.map((commit) => ({
      ...commit,
      authorPersonIds: authors.get(commit.sha) ?? [],
      files: files.get(commit.sha) ?? [],
    }));
    const last = page[page.length - 1];
    if (!last || page.length < pageSize) return;
    cursor = { at: last.authoredAt, sha: last.sha };
  }
}

/**
 * Position of every commit in commit order (`committed_at`, then sha; 1 = oldest). Lineage follows
 * renames in the order commits entered the history, which stays right for rebased branches whose
 * author dates are older than their commit dates. The same numbering as `getRenameEvents`.
 */
export async function getCommitOrders(db: Db, repoId: number): Promise<Map<string, number>> {
  const rows = await db.execute<{ sha: string; ord: string }>(sql`
    select sha, row_number() over (order by committed_at, sha)::text as ord
    from commits where repo_id = ${repoId}
  `);
  return new Map(rows.map((row) => [row.sha, toNumber(row.ord)]));
}

/**
 * Renames in the history (METRICS §8.3) with the commit order (`getCommitOrders`) of the renaming
 * commit. A change whose source path is also changed in the same commit is a copy (`-C` only
 * detects copies of files the commit modifies) and does not transfer lineage.
 */
export async function getRenameEvents(db: Db, repoId: number): Promise<RenameEvent[]> {
  const rows = await db.execute<{ old_path: string; new_path: string; ord: string }>(sql`
    select fc.old_path, fc.path as new_path, o.ord::text as ord
    from file_changes fc
    join (
      select sha, row_number() over (order by committed_at, sha) as ord
      from commits where repo_id = ${repoId}
    ) o on o.sha = fc.sha
    where fc.repo_id = ${repoId}
      and fc.old_path is not null
      and fc.old_path <> fc.path
      and not exists (
        select 1 from file_changes same
        where same.repo_id = fc.repo_id and same.sha = fc.sha and same.path = fc.old_path
      )
  `);
  return rows.map((row) => ({
    oldPath: row.old_path,
    newPath: row.new_path,
    order: toNumber(row.ord),
  }));
}

/** `(revert, target)` pairs where the revert was authored after its target (METRICS §7.5). */
export async function getRevertEdges(db: Db, repoId: number): Promise<RevertEdge[]> {
  const rows = await db.execute<{ revert: string; target: string }>(sql`
    select r.sha as revert, r.reverts_sha as target
    from commits r
    join commits t on t.repo_id = r.repo_id and t.sha = r.reverts_sha
    where r.repo_id = ${repoId} and (r.authored_at, r.sha) > (t.authored_at, t.sha)
  `);
  return rows.map((row) => ({ revert: row.revert, target: row.target }));
}

/** Kind of every person the run can mention: aliases, PR actors and reviewers, PR commit authors. */
export async function getPersonKinds(
  db: Db,
  repoId: number,
): Promise<Map<number, 'user' | 'bot' | 'unlinked'>> {
  const rows = await db.execute<{ id: string; kind: 'user' | 'bot' | 'unlinked' }>(sql`
    select p.id::text as id, p.kind
    from people p
    where p.id in (
      select person_id from person_aliases where repo_id = ${repoId}
      union select author_person_id from pull_requests where repo_id = ${repoId}
      union select first_responder_person_id from pull_requests where repo_id = ${repoId}
      union select reviewer_person_id from pr_reviews where repo_id = ${repoId}
      union select q.id from pr_commits pc
        cross join lateral unnest(pc.author_user_ids) as u(uid)
        join people q on q.github_user_id = u.uid
        where pc.repo_id = ${repoId}
    )
  `);
  return new Map(rows.map((row) => [toNumber(row.id), row.kind]));
}

export interface PullRequestRow {
  number: number;
  state: 'open' | 'closed' | 'merged';
  title: string;
  labels: string[];
  convScope: string | null;
  authorPersonId: number | null;
  createdAt: Date;
  mergedAt: Date | null;
  mergeCommitSha: string | null;
  firstResponseAt: Date | null;
  firstResponderPersonId: number | null;
}

/** Every PR ingested up to the run's GitHub sync, in number order (DATA_MODEL `run_prs`). */
export async function getPullRequests(
  db: Db,
  input: { repoId: number; syncedAt: Date | null },
): Promise<PullRequestRow[]> {
  return db
    .select({
      number: pullRequests.number,
      state: pullRequests.state,
      title: pullRequests.title,
      labels: pullRequests.labels,
      convScope: pullRequests.convScope,
      authorPersonId: pullRequests.authorPersonId,
      createdAt: pullRequests.createdAt,
      mergedAt: pullRequests.mergedAt,
      mergeCommitSha: pullRequests.mergeCommitSha,
      firstResponseAt: pullRequests.firstResponseAt,
      firstResponderPersonId: pullRequests.firstResponderPersonId,
    })
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.repoId, input.repoId),
        input.syncedAt ? lte(pullRequests.updatedAtGh, input.syncedAt) : undefined,
      ),
    )
    .orderBy(asc(pullRequests.number));
}

function groupPairs(rows: readonly { pr: unknown; person: unknown }[]): Map<number, number[]> {
  const grouped = new Map<number, number[]>();
  for (const row of rows) {
    const pr = toNumber(row.pr);
    getOrCreate(grouped, pr, () => []).push(toNumber(row.person));
  }
  return grouped;
}

/** Evidence for the credited set of merged PRs (METRICS §2.4). */
export async function getPrCreditEvidence(
  db: Db,
  input: { repoId: number; syncedAt: Date | null },
): Promise<PrCreditEvidence> {
  const bound = syncedBound(input.syncedAt);
  const authors = await db.execute<{ pr: number; person: string }>(sql`
    select distinct pc.pr_number as pr, p.id::text as person
    from pr_commits pc
    join pull_requests pr on pr.repo_id = pc.repo_id and pr.number = pc.pr_number
    cross join lateral unnest(pc.author_user_ids) as u(uid)
    join people p on p.github_user_id = u.uid
    where pc.repo_id = ${input.repoId} and pr.state = 'merged' and pr.updated_at_gh <= ${bound}
    order by 1, 2
  `);
  const trailers = await db.execute<{ pr: number; person: string }>(sql`
    select distinct pr.number as pr, pa.person_id::text as person
    from pull_requests pr
    join (
      select pr_number, sha from pr_commits where repo_id = ${input.repoId}
      union
      select number, merge_commit_sha from pull_requests
        where repo_id = ${input.repoId} and merge_commit_sha is not null
    ) x on x.pr_number = pr.number
    join commit_authors ca on ca.repo_id = pr.repo_id and ca.sha = x.sha and ca.role = 'coauthor'
    join person_aliases pa on pa.repo_id = pr.repo_id and pa.email_hmac = ca.email_hmac
    where pr.repo_id = ${input.repoId} and pr.state = 'merged' and pr.updated_at_gh <= ${bound}
    order by 1, 2
  `);
  return { commitAuthors: groupPairs(authors), trailers: groupPairs(trailers) };
}

/** Reviews grouped per reviewer and PR (METRICS §5.1); the pure metric code filters bots and authors. */
export async function getReviewPairs(
  db: Db,
  input: { repoId: number; syncedAt: Date | null },
): Promise<ReviewPair[]> {
  const rows = await db.execute<{
    reviewer: string;
    pr: number;
    author: string | null;
    total: number;
    has_substantive: boolean;
    has_approval: boolean;
    first_substantive: string | null;
    first_approval: string | null;
  }>(sql`
    select r.reviewer_person_id::text as reviewer, r.pr_number as pr,
      pr.author_person_id::text as author, count(*)::int as total,
      bool_or(r.is_substantive) as has_substantive,
      bool_or(r.state = 'approved') as has_approval,
      (extract(epoch from min(r.submitted_at) filter (where r.is_substantive)) * 1000)::float8
        as first_substantive,
      (extract(epoch from min(r.submitted_at) filter (where r.state = 'approved')) * 1000)::float8
        as first_approval
    from pr_reviews r
    join pull_requests pr on pr.repo_id = r.repo_id and pr.number = r.pr_number
    where r.repo_id = ${input.repoId} and r.reviewer_person_id is not null
      and pr.updated_at_gh <= ${syncedBound(input.syncedAt)}
    group by r.reviewer_person_id, r.pr_number, pr.author_person_id
    order by 1, 2
  `);
  return rows.map((row) => ({
    reviewerId: toNumber(row.reviewer),
    prNumber: row.pr,
    prAuthorId: row.author === null ? null : toNumber(row.author),
    total: row.total,
    hasSubstantive: row.has_substantive,
    hasApproval: row.has_approval,
    firstSubstantiveAt: toNullableMs(row.first_substantive),
    firstApprovalAt: toNullableMs(row.first_approval),
  }));
}

/** Same-repo closing-issue links of merged PRs, by PR number (METRICS §4.4). */
export async function getClosingIssueLinks(
  db: Db,
  input: { repoId: number; syncedAt: Date | null },
): Promise<Map<number, number[]>> {
  const rows = await db
    .select({ prNumber: prIssueLinks.prNumber, issueNumber: prIssueLinks.issueNumber })
    .from(prIssueLinks)
    .innerJoin(
      pullRequests,
      and(
        eq(pullRequests.repoId, prIssueLinks.repoId),
        eq(pullRequests.number, prIssueLinks.prNumber),
      ),
    )
    .where(
      and(
        eq(prIssueLinks.repoId, input.repoId),
        eq(pullRequests.state, 'merged'),
        input.syncedAt ? lte(pullRequests.updatedAtGh, input.syncedAt) : undefined,
      ),
    )
    .orderBy(asc(prIssueLinks.prNumber), asc(prIssueLinks.issueNumber));
  const links = new Map<number, number[]>();
  for (const row of rows) getOrCreate(links, row.prNumber, () => []).push(row.issueNumber);
  return links;
}

/** Issues linked from PRs, by number. */
export async function getIssues(db: Db, repoId: number): Promise<Map<number, IssueInput>> {
  const rows = await db.select().from(issues).where(eq(issues.repoId, repoId));
  return new Map(
    rows.map((row) => [
      row.number,
      {
        number: row.number,
        state: row.state,
        stateReason: row.stateReason,
        closedAt: row.closedAt?.getTime() ?? null,
        commentCount: row.commentCount,
        reactionCount: row.reactionCount,
        participantCount: row.participantCount,
      },
    ]),
  );
}

export interface PrFilesRow {
  prNumber: number;
  files: { path: string; additions: number; deletions: number }[];
}

/** Files of the run's PRs, one entry per PR with files, in PR number order, in bounded pages. */
export async function* streamPrFiles(
  db: Db,
  input: { repoId: number; syncedAt: Date | null; pageSize?: number },
): AsyncGenerator<PrFilesRow> {
  const pageSize = input.pageSize ?? PR_FILE_PAGE;
  let cursor: { prNumber: number; path: string } | null = null;
  let pending: PrFilesRow | null = null;
  for (;;) {
    const after: SQL | undefined = cursor
      ? or(
          gt(prFiles.prNumber, cursor.prNumber),
          and(eq(prFiles.prNumber, cursor.prNumber), gt(prFiles.path, cursor.path)),
        )
      : undefined;
    const page: PrFileRow[] = await db
      .select({
        prNumber: prFiles.prNumber,
        path: prFiles.path,
        additions: prFiles.additions,
        deletions: prFiles.deletions,
      })
      .from(prFiles)
      .innerJoin(
        pullRequests,
        and(eq(pullRequests.repoId, prFiles.repoId), eq(pullRequests.number, prFiles.prNumber)),
      )
      .where(
        and(
          eq(prFiles.repoId, input.repoId),
          input.syncedAt ? lte(pullRequests.updatedAtGh, input.syncedAt) : undefined,
          after,
        ),
      )
      .orderBy(asc(prFiles.prNumber), asc(prFiles.path))
      .limit(pageSize);
    for (const row of page) {
      if (pending && pending.prNumber !== row.prNumber) {
        yield pending;
        pending = null;
      }
      pending ??= { prNumber: row.prNumber, files: [] };
      pending.files.push({ path: row.path, additions: row.additions, deletions: row.deletions });
    }
    const last = page[page.length - 1];
    if (!last || page.length < pageSize) break;
    cursor = { prNumber: last.prNumber, path: last.path };
  }
  if (pending) yield pending;
}
