import { batched } from '@shiplog/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../client';
import {
  httpEtags,
  issues,
  prCommits,
  prFiles,
  prIssueLinks,
  prReviews,
  pullRequests,
} from '../schema';

const ROWS_PER_STATEMENT = 1000;
// Pull requests per transaction; each carries a handful of reviews, so statements stay small.
const PRS_PER_TRANSACTION = 100;
// Matches core's `parsePrSuffix` (a trailing `(#123)`), limited to 9 digits to fit an integer.
const PR_SUFFIX_PATTERN = '\\(#([0-9]{1,9})\\)\\s*$';

// Postgres text cannot hold NUL; GitHub text occasionally does.
const clean = (text: string): string => text.replaceAll('\u0000', '');
const cleanOrNull = (text: string | null): string | null => (text === null ? null : clean(text));

export interface ReviewFacts {
  ghId: number;
  reviewerPersonId: number | null;
  state: 'approved' | 'changes_requested' | 'commented' | 'dismissed';
  submittedAt: Date;
  inlineCommentCount: number;
  bodyLength: number;
  isSubstantive: boolean;
}

export interface PullRequestFacts {
  number: number;
  ghId: number;
  nodeId: string;
  title: string;
  bodyExcerpt: string | null;
  state: 'open' | 'closed' | 'merged';
  isDraft: boolean;
  authorPersonId: number | null;
  mergedByPersonId: number | null;
  createdAt: Date;
  updatedAtGh: Date;
  mergedAt: Date | null;
  closedAt: Date | null;
  mergeCommitSha: string | null;
  baseRef: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  labels: string[];
  convType: string | null;
  convScope: string | null;
  firstResponseAt: Date | null;
  firstResponderPersonId: number | null;
  reviews: ReviewFacts[];
  closingIssueNumbers: number[];
}

/**
 * Upserts pull requests with their reviews and closing-issue links, one transaction per 100 PRs
 * (ARCHITECTURE §4.3). A PR's reviews and links are replaced wholesale by the incoming ones, so a
 * re-run never duplicates them. `details_fetched_at` is kept: files and commits are refreshed by
 * `writePrDetails`.
 */
export async function writePullRequests(
  db: Db,
  input: { repoId: number; prs: readonly PullRequestFacts[] },
): Promise<void> {
  const { repoId } = input;
  for await (const group of batched(input.prs, PRS_PER_TRANSACTION)) {
    await db.transaction(async (tx) => {
      await tx
        .insert(pullRequests)
        .values(
          group.map((pr) => ({
            repoId,
            number: pr.number,
            ghId: pr.ghId,
            nodeId: pr.nodeId,
            title: clean(pr.title),
            bodyExcerpt: cleanOrNull(pr.bodyExcerpt),
            state: pr.state,
            isDraft: pr.isDraft,
            authorPersonId: pr.authorPersonId,
            mergedByPersonId: pr.mergedByPersonId,
            createdAt: pr.createdAt,
            updatedAtGh: pr.updatedAtGh,
            mergedAt: pr.mergedAt,
            closedAt: pr.closedAt,
            mergeCommitSha: pr.mergeCommitSha,
            baseRef: clean(pr.baseRef),
            additions: pr.additions,
            deletions: pr.deletions,
            changedFiles: pr.changedFiles,
            labels: pr.labels.map(clean),
            convType: pr.convType,
            convScope: pr.convScope,
            firstResponseAt: pr.firstResponseAt,
            firstResponderPersonId: pr.firstResponderPersonId,
          })),
        )
        .onConflictDoUpdate({
          target: [pullRequests.repoId, pullRequests.number],
          set: {
            ghId: sql`excluded.gh_id`,
            nodeId: sql`excluded.node_id`,
            title: sql`excluded.title`,
            bodyExcerpt: sql`excluded.body_excerpt`,
            state: sql`excluded.state`,
            isDraft: sql`excluded.is_draft`,
            authorPersonId: sql`excluded.author_person_id`,
            mergedByPersonId: sql`excluded.merged_by_person_id`,
            createdAt: sql`excluded.created_at`,
            updatedAtGh: sql`excluded.updated_at_gh`,
            mergedAt: sql`excluded.merged_at`,
            closedAt: sql`excluded.closed_at`,
            mergeCommitSha: sql`excluded.merge_commit_sha`,
            baseRef: sql`excluded.base_ref`,
            additions: sql`excluded.additions`,
            deletions: sql`excluded.deletions`,
            changedFiles: sql`excluded.changed_files`,
            labels: sql`excluded.labels`,
            convType: sql`excluded.conv_type`,
            convScope: sql`excluded.conv_scope`,
            firstResponseAt: sql`excluded.first_response_at`,
            firstResponderPersonId: sql`excluded.first_responder_person_id`,
          },
        });

      const numbers = group.map((pr) => pr.number);
      await tx
        .delete(prReviews)
        .where(and(eq(prReviews.repoId, repoId), inArray(prReviews.prNumber, numbers)));
      await tx
        .delete(prIssueLinks)
        .where(and(eq(prIssueLinks.repoId, repoId), inArray(prIssueLinks.prNumber, numbers)));

      const reviews = group.flatMap((pr) =>
        pr.reviews.map((review) => ({ ...review, repoId, prNumber: pr.number })),
      );
      for await (const chunk of batched(reviews, ROWS_PER_STATEMENT)) {
        await tx
          .insert(prReviews)
          .values(chunk)
          .onConflictDoUpdate({
            target: prReviews.ghId,
            set: {
              repoId: sql`excluded.repo_id`,
              prNumber: sql`excluded.pr_number`,
              reviewerPersonId: sql`excluded.reviewer_person_id`,
              state: sql`excluded.state`,
              submittedAt: sql`excluded.submitted_at`,
              inlineCommentCount: sql`excluded.inline_comment_count`,
              bodyLength: sql`excluded.body_length`,
              isSubstantive: sql`excluded.is_substantive`,
            },
          });
      }
      const links = group.flatMap((pr) =>
        [...new Set(pr.closingIssueNumbers)].map((issueNumber) => ({
          repoId,
          prNumber: pr.number,
          issueNumber,
        })),
      );
      for await (const chunk of batched(links, ROWS_PER_STATEMENT)) {
        await tx.insert(prIssueLinks).values(chunk);
      }
    });
  }
}

export interface PrDetailsFacts {
  number: number;
  files: { path: string; additions: number; deletions: number }[];
  commits: { sha: string; authorUserIds: number[]; messageHeadline: string | null }[];
}

/**
 * Replaces the files and commits of merged PRs and stamps `details_fetched_at`. Idempotent: rows
 * for the given PRs are deleted and re-inserted in one transaction.
 */
export async function writePrDetails(
  db: Db,
  input: { repoId: number; fetchedAt: Date; details: readonly PrDetailsFacts[] },
): Promise<void> {
  const { repoId } = input;
  for await (const group of batched(input.details, PRS_PER_TRANSACTION)) {
    await db.transaction(async (tx) => {
      const numbers = group.map((d) => d.number);
      await tx
        .delete(prFiles)
        .where(and(eq(prFiles.repoId, repoId), inArray(prFiles.prNumber, numbers)));
      await tx
        .delete(prCommits)
        .where(and(eq(prCommits.repoId, repoId), inArray(prCommits.prNumber, numbers)));

      const files = group.flatMap((d) => {
        const byPath = new Map(d.files.map((f) => [clean(f.path), f]));
        return [...byPath].map(([path, f]) => ({
          repoId,
          prNumber: d.number,
          path,
          additions: f.additions,
          deletions: f.deletions,
        }));
      });
      for await (const chunk of batched(files, ROWS_PER_STATEMENT)) {
        await tx.insert(prFiles).values(chunk);
      }
      const commits = group.flatMap((d) => {
        const bySha = new Map(d.commits.map((c) => [c.sha, c]));
        return [...bySha.values()].map((c) => ({
          repoId,
          prNumber: d.number,
          sha: c.sha,
          authorUserIds: c.authorUserIds,
          messageHeadline: cleanOrNull(c.messageHeadline),
        }));
      });
      for await (const chunk of batched(commits, ROWS_PER_STATEMENT)) {
        await tx.insert(prCommits).values(chunk);
      }
      await tx
        .update(pullRequests)
        .set({ detailsFetchedAt: input.fetchedAt })
        .where(and(eq(pullRequests.repoId, repoId), inArray(pullRequests.number, numbers)));
    });
  }
}

export interface IssueFacts {
  number: number;
  ghId: number;
  title: string;
  authorPersonId: number | null;
  state: 'open' | 'closed';
  stateReason: string | null;
  createdAt: Date;
  closedAt: Date | null;
  updatedAtGh: Date;
  commentCount: number;
  reactionCount: number;
  participantCount: number;
  labels: string[];
}

/** Upserts issues linked from pull requests. */
export async function writeIssues(
  db: Db,
  input: { repoId: number; issues: readonly IssueFacts[] },
): Promise<void> {
  for await (const chunk of batched(input.issues, ROWS_PER_STATEMENT)) {
    await db
      .insert(issues)
      .values(
        chunk.map((issue) => ({
          ...issue,
          repoId: input.repoId,
          title: clean(issue.title),
          labels: issue.labels.map(clean),
        })),
      )
      .onConflictDoUpdate({
        target: [issues.repoId, issues.number],
        set: {
          ghId: sql`excluded.gh_id`,
          title: sql`excluded.title`,
          authorPersonId: sql`excluded.author_person_id`,
          state: sql`excluded.state`,
          stateReason: sql`excluded.state_reason`,
          createdAt: sql`excluded.created_at`,
          closedAt: sql`excluded.closed_at`,
          updatedAtGh: sql`excluded.updated_at_gh`,
          commentCount: sql`excluded.comment_count`,
          reactionCount: sql`excluded.reaction_count`,
          participantCount: sql`excluded.participant_count`,
          labels: sql`excluded.labels`,
        },
      });
  }
}

/**
 * Sets `commits.pr_number` from three kinds of evidence, strongest first: the PR's merge commit
 * (a squash or rebase landing commit), then a commit listed among the merged PR's own commits,
 * then a trailing `(#N)` in the subject naming a merged PR. Links are rebuilt from scratch, so
 * the result depends only on the stored facts and re-running is harmless. Returns how many
 * commits are linked.
 */
export async function linkCommitsToPrs(db: Db, repoId: number): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`update commits set pr_number = null where repo_id = ${repoId} and pr_number is not null`,
    );
    await tx.execute(sql`
      update commits c set pr_number = p.number
      from pull_requests p
      where c.repo_id = ${repoId} and p.repo_id = c.repo_id
        and p.state = 'merged' and p.merge_commit_sha = c.sha
    `);
    await tx.execute(sql`
      update commits c set pr_number = x.number
      from (
        select pc.sha, min(pc.pr_number) as number
        from pr_commits pc
        join pull_requests p on p.repo_id = pc.repo_id and p.number = pc.pr_number
        where pc.repo_id = ${repoId} and p.state = 'merged'
        group by pc.sha
      ) x
      where c.repo_id = ${repoId} and c.sha = x.sha and c.pr_number is null
    `);
    await tx.execute(sql`
      update commits c set pr_number = p.number
      from pull_requests p
      where c.repo_id = ${repoId} and c.pr_number is null
        and p.repo_id = c.repo_id and p.state = 'merged'
        and c.subject ~ ${PR_SUFFIX_PATTERN}
        and p.number = substring(c.subject from ${PR_SUFFIX_PATTERN})::int
    `);
    const [row] = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from commits where repo_id = ${repoId} and pr_number is not null`,
    );
    return row?.n ?? 0;
  });
}

export interface EtagEntryInput {
  etag: string;
  lastModified: string | null;
  body: unknown;
}

/** Stores the validator and body of a conditional request (`http_etags`). */
export async function writeEtag(
  db: Db,
  input: { key: string; entry: EtagEntryInput; now: Date },
): Promise<void> {
  const values = {
    etag: input.entry.etag,
    lastModified: input.entry.lastModified,
    body: input.entry.body,
    updatedAt: input.now,
  };
  await db
    .insert(httpEtags)
    .values({ key: input.key, ...values })
    .onConflictDoUpdate({ target: httpEtags.key, set: values });
}
