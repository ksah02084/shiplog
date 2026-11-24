import { boolean, index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { bigintNumber, shaCheck, timestamptz } from './columns';
import { prState, reviewState } from './enums';
import { people } from './identity';
import { repos } from './repos';

const repoIdColumn = () =>
  bigintNumber()
    .notNull()
    .references(() => repos.id, { onDelete: 'cascade' });

export const pullRequests = pgTable(
  'pull_requests',
  {
    repoId: repoIdColumn(),
    number: integer().notNull(),
    ghId: bigintNumber().notNull().unique('pull_requests_gh_id_key'),
    nodeId: text().notNull(),
    title: text().notNull(),
    // First 16 KB. LLM input only, never rendered.
    bodyExcerpt: text(),
    state: prState().notNull(),
    isDraft: boolean().notNull().default(false),
    // Null = deleted account.
    authorPersonId: bigintNumber().references(() => people.id),
    // Display only, never credited.
    mergedByPersonId: bigintNumber(),
    createdAt: timestamptz().notNull(),
    updatedAtGh: timestamptz().notNull(),
    mergedAt: timestamptz(),
    closedAt: timestamptz(),
    mergeCommitSha: text(),
    baseRef: text().notNull(),
    // GitHub's raw numbers, context only.
    additions: integer().notNull(),
    deletions: integer().notNull(),
    changedFiles: integer().notNull(),
    // Lowercased.
    labels: text().array().notNull().default([]),
    convType: text(),
    convScope: text(),
    // Earliest non-author, non-bot review or comment.
    firstResponseAt: timestamptz(),
    firstResponderPersonId: bigintNumber(),
    // Files and commits fetched (merged PRs only).
    detailsFetchedAt: timestamptz(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.number] }),
    index('pull_requests_repo_id_merged_at_idx').on(t.repoId, t.mergedAt),
    index('pull_requests_repo_id_author_person_id_idx').on(t.repoId, t.authorPersonId),
    index('pull_requests_repo_id_updated_at_gh_idx').on(t.repoId, t.updatedAtGh),
    index('pull_requests_title_trgm_idx').using('gin', t.title.op('gin_trgm_ops')),
    shaCheck('pull_requests_merge_commit_sha_check', t.mergeCommitSha),
  ],
);

export const prReviews = pgTable(
  'pr_reviews',
  {
    ghId: bigintNumber().primaryKey(),
    repoId: repoIdColumn(),
    prNumber: integer().notNull(),
    reviewerPersonId: bigintNumber(),
    state: reviewState().notNull(),
    submittedAt: timestamptz().notNull(),
    inlineCommentCount: integer().notNull(),
    // Trimmed, quotes stripped.
    bodyLength: integer().notNull(),
    isSubstantive: boolean().notNull(),
  },
  (t) => [
    index('pr_reviews_repo_id_reviewer_submitted_at_idx').on(
      t.repoId,
      t.reviewerPersonId,
      t.submittedAt,
    ),
    index('pr_reviews_repo_id_pr_number_idx').on(t.repoId, t.prNumber),
  ],
);

export const prFiles = pgTable(
  'pr_files',
  {
    repoId: repoIdColumn(),
    prNumber: integer().notNull(),
    path: text().notNull(),
    additions: integer().notNull(),
    deletions: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.prNumber, t.path] }),
    // Area-prefix queries.
    index('pr_files_repo_id_path_idx').on(t.repoId, t.path.op('text_pattern_ops')),
  ],
);

export const prCommits = pgTable(
  'pr_commits',
  {
    repoId: repoIdColumn(),
    prNumber: integer().notNull(),
    sha: text().notNull(),
    // GitHub user id of the commit's git author, when it has an account (0 or 1 element).
    // Co-authors come from the `Co-authored-by` trailers of the landing commit (METRICS 2.4).
    authorUserIds: bigintNumber().array().notNull().default([]),
    // First line of the commit message (display and trailer-free context).
    messageHeadline: text(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.prNumber, t.sha] }),
    index('pr_commits_repo_id_sha_idx').on(t.repoId, t.sha),
    shaCheck('pr_commits_sha_check', t.sha),
  ],
);

export const prIssueLinks = pgTable(
  'pr_issue_links',
  {
    repoId: repoIdColumn(),
    prNumber: integer().notNull(),
    issueNumber: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.prNumber, t.issueNumber] }),
    index('pr_issue_links_repo_id_issue_number_idx').on(t.repoId, t.issueNumber),
  ],
);

// Only issues linked from PRs are stored.
export const issues = pgTable(
  'issues',
  {
    repoId: repoIdColumn(),
    number: integer().notNull(),
    ghId: bigintNumber().notNull(),
    title: text().notNull(),
    authorPersonId: bigintNumber(),
    // `open` | `closed`
    state: text().notNull(),
    // `completed` | `not_planned` | `reopened`
    stateReason: text(),
    createdAt: timestamptz().notNull(),
    closedAt: timestamptz(),
    updatedAtGh: timestamptz().notNull(),
    commentCount: integer().notNull(),
    reactionCount: integer().notNull(),
    participantCount: integer().notNull(),
    labels: text().array().notNull().default([]),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.number] })],
);

export const httpEtags = pgTable('http_etags', {
  // Method + URL.
  key: text().primaryKey(),
  etag: text().notNull(),
  lastModified: text(),
  body: jsonb().notNull(),
  updatedAt: timestamptz().notNull().defaultNow(),
});
