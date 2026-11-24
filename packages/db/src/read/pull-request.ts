import {
  COUNTED_CLASSES,
  classifyPath,
  type FileClass,
  isOutlier,
  issueWeight,
  PR_SUMMARY_PROMPT_VERSION,
  parseGitattributes,
} from '@shiplog/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../client';
import { epochMs, syncedBefore } from './person-scope';
import { getRunInfo, type RunInfo } from './run-info';

// The pull request page (UI 4.7). Everything is scoped to the run: the PR must be in `run_prs`,
// credits come from `run_pr_credits`, and reviews and issues are bounded by `github_synced_at`
// (ARCHITECTURE 5). The PR body is never selected: the page does not render it.

/** Files, reviews and commits listed at most; the totals say how many there are. */
export const PR_FILES_LIMIT = 300;
export const PR_REVIEWS_LIMIT = 200;
export const PR_COMMITS_LIMIT = 100;
/** The most files read for classification; GitHub itself lists at most 3,000 files of a PR. */
const PR_FILES_READ_LIMIT = 5000;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** A person on the page. `hasPage` is false when the run has no profile for them (no link). */
export interface PrPerson {
  personId: number;
  /** URL identity: the GitHub login, or `~<personId>`. */
  identity: string;
  displayName: string;
  isBot: boolean;
  isUnlinked: boolean;
  /** The person has a profile page in this run, so a link to it resolves. */
  hasPage: boolean;
}

export type PrExclusionReason = 'generated' | 'vendored' | 'lockfile' | 'binary' | 'outlier';

export interface PrFileRow {
  /** The path as stored: non-UTF-8 paths are C-quoted (`caf\351`). */
  path: string;
  additions: number;
  deletions: number;
  fileClass: string;
  /** Null for a counted file; otherwise why its lines are left out (METRICS 3.3). */
  excludedReason: PrExclusionReason | null;
  /** The deepest directory of the run that contains the file; the root when its own is gone. */
  area: { path: string; name: string };
}

export interface PrReviewRow {
  reviewer: PrPerson | null;
  state: 'approved' | 'changes_requested' | 'commented' | 'dismissed' | 'pending';
  submittedAt: Date;
  /** Left a substantive review (METRICS 5.1). */
  substantive: boolean;
  inlineComments: number;
  /** Gave the PR's first response (METRICS 5.3). */
  firstResponder: boolean;
  /** False for a bot or the PR's own author: those reviews are not counted. */
  counted: boolean;
}

export interface PrIssueRow {
  number: number;
  /** Null when the issue itself was not fetched. */
  title: string | null;
  /** `min(5, 1 + log2(1 + engagement))` (METRICS 4.4); null without the issue. */
  weight: number | null;
  /** The issue counts as closed by this PR for its credited people. */
  counted: boolean;
  state: 'open' | 'closed' | 'unknown';
}

export interface PrCommitRow {
  sha: string;
  headline: string | null;
}

export interface PullRequestDetail {
  run: RunInfo;
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  isDraft: boolean;
  /** Lowercased labels. */
  labels: string[];
  baseRef: string;
  kind: string;
  kindSource: string;
  isReverted: boolean;
  createdAt: Date;
  mergedAt: Date | null;
  closedAt: Date | null;
  /** `merged_at - created_at`, drafts included (METRICS 4.3); null unless merged. */
  hoursToMerge: number | null;
  /** The GitHub author; credit is the `credits` list. */
  author: PrPerson | null;
  /** Credited authors (merged PRs): the author and co-authors (METRICS 2.4). */
  credits: { person: PrPerson; role: 'author' | 'coauthor' }[];
  /** Who pressed merge: shown for context, never credited. */
  mergedBy: PrPerson | null;
  /** One-line summary when one was written; null otherwise. */
  summary: string | null;
  /** Modules the PR touched, the primary one first. */
  areas: { path: string; name: string; isPrimary: boolean }[];
  /** Counted, non-outlier changed lines (`run_prs.lines_effective`, METRICS 8.4). */
  linesEffective: number;
  files: {
    total: number;
    countedTotal: number;
    /** Additions plus deletions of the counted files (all of them, not only the rows listed). */
    countedLines: number;
    excludedTotal: number;
    /** Excluded files per reason. */
    excludedByReason: Partial<Record<PrExclusionReason, number>>;
    /** The first `PR_FILES_LIMIT` files, the biggest changes first. */
    rows: PrFileRow[];
  };
  reviews: { total: number; rows: PrReviewRow[] };
  issues: PrIssueRow[];
  commits: { total: number; rows: PrCommitRow[] };
}

type PrRow = {
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  is_draft: boolean;
  labels: string[];
  base_ref: string;
  created_ms: number;
  merged_ms: number | null;
  closed_ms: number | null;
  author_id: number | null;
  merged_by_id: number | null;
  first_responder_id: number | null;
  first_response_ms: number | null;
  kind: string;
  kind_source: string;
  is_reverted: boolean;
  lines_effective: number;
  primary_area_id: number | null;
  module_area_ids: number[];
};

/** The end of the run's sync as an ISO string; no bound when the run never synced. */
const syncedAt = (run: Pick<RunInfo, 'githubSyncedAt'>): string =>
  (run.githubSyncedAt ?? new Date('9999-01-01T00:00:00Z')).toISOString();

/**
 * Whether the run has the PR, by the `run_prs` primary key. The route guard asks this before
 * anything streams, so an unknown or too new PR number is a real 404.
 */
export async function hasPullRequestInRun(
  db: Db,
  run: RunInfo & { repoId: number },
  number: number,
): Promise<boolean> {
  if (!Number.isSafeInteger(number) || number < 1 || number > 2_147_483_647) return false;
  const result = await db.execute<{ found: number }>(sql`
    SELECT 1 AS found
    FROM run_prs rp
    JOIN pull_requests pr ON pr.repo_id = ${run.repoId} AND pr.number = rp.pr_number
    WHERE rp.run_id = ${run.id} AND rp.pr_number = ${number}
      AND (pr.merged_at IS NULL OR pr.merged_at <= ${syncedAt(run)}::timestamptz)
    LIMIT 1
  `);
  return result.length > 0;
}

async function readPeople(
  db: Db,
  runId: string,
  ids: readonly number[],
): Promise<Map<number, PrPerson>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const result = await db.execute<{
    id: number;
    login: string | null;
    display_name: string;
    kind: string;
    in_run: boolean;
    is_bot: boolean | null;
  }>(sql`
    SELECT p.id::int AS id, p.login, p.display_name, p.kind::text AS kind,
           (s.person_id IS NOT NULL) AS in_run, s.is_bot
    FROM people p
    LEFT JOIN run_person_stats s ON s.run_id = ${runId} AND s.person_id = p.id
    WHERE p.id IN (${sql.join(
      unique.map((id) => sql`${id}`),
      sql`, `,
    )})
  `);
  return new Map(
    [...result].map((row) => [
      row.id,
      {
        personId: row.id,
        identity: row.login ?? `~${row.id}`,
        displayName: row.display_name,
        isBot: row.is_bot ?? row.kind === 'bot',
        isUnlinked: row.kind === 'unlinked',
        hasPage: row.in_run,
      },
    ]),
  );
}

const NO_ATTRIBUTES = parseGitattributes('');
const NO_GENERATED = new Set<string>();

/** The parent directories of a path, deepest first, ending with the root (`''`). */
function ancestorsOf(path: string): string[] {
  const dirs: string[] = [];
  let cut = path.lastIndexOf('/');
  while (cut > 0) {
    dirs.push(path.slice(0, cut));
    cut = path.lastIndexOf('/', cut - 1);
  }
  dirs.push('');
  return dirs;
}

async function readFiles(
  db: Db,
  run: RunInfo & { repoId: number },
  number: number,
): Promise<PullRequestDetail['files']> {
  // The class of a path that exists at HEAD is the run's own (it knows `.gitattributes` and
  // generated markers); a path that is gone is classified by its name alone.
  const result = await db.execute<{
    path: string;
    additions: number;
    deletions: number;
    head_class: FileClass | null;
    total: number;
  }>(sql`
    SELECT f.path, f.additions::int AS additions, f.deletions::int AS deletions,
           rf.file_class::text AS head_class, (count(*) OVER ())::int AS total
    FROM pr_files f
    LEFT JOIN run_files rf ON rf.run_id = ${run.id} AND rf.path = f.path
    WHERE f.repo_id = ${run.repoId} AND f.pr_number = ${number}
    LIMIT ${PR_FILES_READ_LIMIT}
  `);
  const classified = [...result].map((file) => {
    const fileClass =
      file.head_class ??
      classifyPath(file.path, { attributes: NO_ATTRIBUTES, generatedPaths: NO_GENERATED });
    const counted = COUNTED_CLASSES.has(fileClass);
    const outlier =
      counted && isOutlier({ fileClass, additions: file.additions, deletions: file.deletions });
    const excludedReason: PrExclusionReason | null = !counted
      ? (fileClass as PrExclusionReason)
      : outlier
        ? 'outlier'
        : null;
    return { ...file, fileClass, excludedReason };
  });
  const excludedByReason: Partial<Record<PrExclusionReason, number>> = {};
  for (const file of classified) {
    if (file.excludedReason) {
      excludedByReason[file.excludedReason] = (excludedByReason[file.excludedReason] ?? 0) + 1;
    }
  }
  const excludedTotal = classified.filter((file) => file.excludedReason !== null).length;
  const countedLines = classified
    .filter((file) => file.excludedReason === null)
    .reduce((total, file) => total + file.additions + file.deletions, 0);
  const shown = [...classified]
    .sort(
      (a, b) =>
        b.additions + b.deletions - (a.additions + a.deletions) || (a.path < b.path ? -1 : 1),
    )
    .slice(0, PR_FILES_LIMIT);

  // Each shown file's area: the deepest directory that still exists in the run.
  const candidates = [...new Set(shown.flatMap((file) => ancestorsOf(file.path)))];
  const areas =
    candidates.length === 0
      ? []
      : [
          ...(await db.execute<{ path: string; name: string }>(sql`
            SELECT path, name FROM run_areas
            WHERE run_id = ${run.id} AND path IN (${sql.join(
              candidates.map((path) => sql`${path}`),
              sql`, `,
            )})
          `)),
        ];
  const areaOf = new Map(areas.map((area) => [area.path, area]));
  return {
    total: result[0]?.total ?? 0,
    countedTotal: classified.length - excludedTotal,
    countedLines,
    excludedTotal,
    excludedByReason,
    rows: shown.map((file): PrFileRow => {
      const dir = ancestorsOf(file.path).find((candidate) => areaOf.has(candidate)) ?? '';
      const area = areaOf.get(dir);
      return {
        path: file.path,
        additions: file.additions,
        deletions: file.deletions,
        fileClass: file.fileClass,
        excludedReason: file.excludedReason,
        area: { path: dir, name: dir === '' ? (area?.name ?? '(root)') : (area?.name ?? dir) },
      };
    }),
  };
}

async function readIssues(
  db: Db,
  run: RunInfo & { repoId: number },
  pr: PrRow,
): Promise<PrIssueRow[]> {
  const result = await db.execute<{
    number: number;
    title: string | null;
    state: string | null;
    state_reason: string | null;
    closed_ms: number | null;
    comments: number | null;
    reactions: number | null;
    participants: number | null;
  }>(sql`
    SELECT l.issue_number::int AS number, i.title, i.state, i.state_reason,
           ${epochMs('i.closed_at')} AS closed_ms, i.comment_count::int AS comments,
           i.reaction_count::int AS reactions, i.participant_count::int AS participants
    FROM pr_issue_links l
    LEFT JOIN issues i ON i.repo_id = l.repo_id AND i.number = l.issue_number
    WHERE l.repo_id = ${run.repoId} AND l.pr_number = ${pr.number}
    ORDER BY l.issue_number
  `);
  const syncedMs = Date.parse(syncedAt(run));
  return [...result].map((issue): PrIssueRow => {
    if (issue.title === null || issue.comments === null) {
      return { number: issue.number, title: null, weight: null, counted: false, state: 'unknown' };
    }
    // An issue closed after the run's sync was still open for the run.
    const closedAt =
      issue.closed_ms !== null && issue.closed_ms <= syncedMs ? issue.closed_ms : null;
    const isClosed = issue.state === 'closed' && closedAt !== null;
    // METRICS 4.4: closed, not as not-planned, and no earlier than a day before the merge.
    const counted =
      pr.state === 'merged' &&
      isClosed &&
      issue.state_reason !== 'not_planned' &&
      pr.merged_ms !== null &&
      closedAt >= pr.merged_ms - DAY_MS;
    return {
      number: issue.number,
      title: issue.title,
      weight: issueWeight({
        commentCount: issue.comments,
        reactionCount: issue.reactions ?? 0,
        participantCount: issue.participants ?? 0,
      }),
      counted,
      state: isClosed ? 'closed' : 'open',
    };
  });
}

/**
 * Everything the pull request page shows (UI 4.7) for one PR of a run: the PR with its kind,
 * credited authors and roles, the merger (never credited), summary, modules touched, files with
 * their class and why a file is left out, reviews, linked issues with their engagement weight and
 * the landing commits. Null when the run is unknown or unfinished or does not contain the PR.
 */
export async function getPullRequest(
  db: Db,
  params: { runId: string; number: number },
): Promise<PullRequestDetail | null> {
  const info = await getRunInfo(db, params.runId);
  if (!info || info.repoId === null) return null;
  const run = { ...info, repoId: info.repoId };
  if (!(await hasPullRequestInRun(db, run, params.number))) return null;

  const [pr] = await db.execute<PrRow>(sql`
    SELECT pr.number::int AS number, pr.title, pr.state::text AS state, pr.is_draft, pr.labels,
           pr.base_ref, ${epochMs('pr.created_at')} AS created_ms,
           ${epochMs('pr.merged_at')} AS merged_ms, ${epochMs('pr.closed_at')} AS closed_ms,
           pr.author_person_id::int AS author_id, pr.merged_by_person_id::int AS merged_by_id,
           pr.first_responder_person_id::int AS first_responder_id,
           ${epochMs('pr.first_response_at')} AS first_response_ms,
           rp.kind::text AS kind, rp.kind_source::text AS kind_source, rp.is_reverted,
           rp.lines_effective::float8 AS lines_effective, rp.primary_area_id::int AS primary_area_id,
           rp.module_area_ids
    FROM pull_requests pr
    JOIN run_prs rp ON rp.run_id = ${run.id} AND rp.pr_number = pr.number
    WHERE pr.repo_id = ${run.repoId} AND pr.number = ${params.number}
  `);
  if (!pr) return null;

  const [credits, reviews, reviewTotal, commits, summary, areas, files, issues] = await Promise.all(
    [
      db.execute<{ person_id: number; role: 'author' | 'coauthor' }>(sql`
      SELECT person_id::int AS person_id, role::text AS role FROM run_pr_credits
      WHERE run_id = ${run.id} AND pr_number = ${pr.number}
      ORDER BY (role = 'author') DESC, person_id
    `),
      db.execute<{
        reviewer_id: number | null;
        state: PrReviewRow['state'];
        submitted_ms: number;
        substantive: boolean;
        inline_comments: number;
      }>(sql`
      SELECT reviewer_person_id::int AS reviewer_id, state::text AS state,
             ${epochMs('submitted_at')} AS submitted_ms, is_substantive AS substantive,
             inline_comment_count::int AS inline_comments
      FROM pr_reviews
      WHERE repo_id = ${run.repoId} AND pr_number = ${pr.number} ${syncedBefore(run, 'submitted_at')}
      ORDER BY submitted_at, gh_id
      LIMIT ${PR_REVIEWS_LIMIT}
    `),
      db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM pr_reviews
      WHERE repo_id = ${run.repoId} AND pr_number = ${pr.number} ${syncedBefore(run, 'submitted_at')}
    `),
      db.execute<{ sha: string; headline: string | null; total: number }>(sql`
      SELECT pc.sha, pc.message_headline AS headline, (count(*) OVER ())::int AS total
      FROM pr_commits pc
      LEFT JOIN commits c ON c.repo_id = pc.repo_id AND c.sha = pc.sha
      WHERE pc.repo_id = ${run.repoId} AND pc.pr_number = ${pr.number}
      -- Oldest first when the commit is known; the table keeps no position of its own.
      ORDER BY c.committed_at NULLS LAST, pc.sha
      LIMIT ${PR_COMMITS_LIMIT}
    `),
      db.execute<{ one_line: string | null }>(sql`
      SELECT output->>'one_line' AS one_line FROM pr_summaries
      WHERE repo_id = ${run.repoId} AND pr_number = ${pr.number} AND status = 'ok'
        AND prompt_version = ${PR_SUMMARY_PROMPT_VERSION}
      ORDER BY created_at DESC LIMIT 1
    `),
      pr.module_area_ids.length === 0
        ? Promise.resolve([] as { id: number; path: string; name: string }[])
        : db.execute<{ id: number; path: string; name: string }>(sql`
          SELECT id::int AS id, path, name FROM run_areas
          WHERE run_id = ${run.id} AND id IN (${sql.join(
            pr.module_area_ids.map((id) => sql`${id}`),
            sql`, `,
          )})
        `),
      readFiles(db, run, pr.number),
      readIssues(db, run, pr),
    ],
  );

  const people = await readPeople(db, run.id, [
    ...(pr.author_id === null ? [] : [pr.author_id]),
    ...(pr.merged_by_id === null ? [] : [pr.merged_by_id]),
    ...credits.map((credit) => credit.person_id),
    ...reviews.flatMap((review) => (review.reviewer_id === null ? [] : [review.reviewer_id])),
  ]);
  const personOf = (id: number | null) => (id === null ? null : (people.get(id) ?? null));
  const merged = pr.merged_ms === null ? null : new Date(pr.merged_ms);

  return {
    run,
    number: pr.number,
    title: pr.title,
    state: pr.state,
    isDraft: pr.is_draft,
    labels: pr.labels,
    baseRef: pr.base_ref,
    kind: pr.kind,
    kindSource: pr.kind_source,
    isReverted: pr.is_reverted,
    createdAt: new Date(pr.created_ms),
    mergedAt: merged,
    closedAt: pr.closed_ms === null ? null : new Date(pr.closed_ms),
    hoursToMerge:
      pr.merged_ms === null ? null : Math.max(0, (pr.merged_ms - pr.created_ms) / HOUR_MS),
    author: personOf(pr.author_id),
    credits: [...credits].flatMap((credit) => {
      const person = personOf(credit.person_id);
      return person ? [{ person, role: credit.role }] : [];
    }),
    mergedBy: personOf(pr.merged_by_id),
    summary: summary[0]?.one_line ?? null,
    areas: [...areas]
      .map((area) => ({
        path: area.path,
        name: area.path === '' ? '(root)' : area.name,
        isPrimary: area.id === pr.primary_area_id,
      }))
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || (a.path < b.path ? -1 : 1)),
    linesEffective: pr.lines_effective,
    files,
    reviews: {
      total: reviewTotal[0]?.n ?? 0,
      rows: [...reviews].map((review): PrReviewRow => {
        const reviewer = personOf(review.reviewer_id);
        const submittedAt = new Date(review.submitted_ms);
        return {
          reviewer,
          state: review.state,
          submittedAt,
          substantive: review.substantive,
          inlineComments: review.inline_comments,
          firstResponder:
            review.reviewer_id !== null &&
            review.reviewer_id === pr.first_responder_id &&
            pr.first_response_ms === review.submitted_ms,
          counted: reviewer !== null && !reviewer.isBot && review.reviewer_id !== pr.author_id,
        };
      }),
    },
    issues,
    commits: {
      total: commits[0]?.total ?? 0,
      rows: [...commits].map((commit) => ({ sha: commit.sha, headline: commit.headline })),
    },
  };
}
