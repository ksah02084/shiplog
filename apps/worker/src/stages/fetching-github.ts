import { type GithubActor, isAppError, parseConventional, type RunWarning } from '@shiplog/core';
import { getPrsNeedingDetails } from '@shiplog/db/worker';
import {
  type IssueFacts,
  linkCommitsToPrs,
  type PullRequestFacts,
  updateRunFields,
  upsertGithubActors,
  writeIssues,
  writePrDetails,
  writePullRequests,
} from '@shiplog/db/write';
import {
  fetchIssues,
  fetchPrDetails,
  fetchPullRequests,
  type IssueRecord,
  type PrListItem,
} from '@shiplog/github';
import type { WorkerDeps } from '../deps';
import type { StageContext, StageFn } from '../pipeline/types';
import { isIncrementalRun, requireRepo } from './support';

const DETAILS_PAGE_SIZE = 200;

type ActorIds = ReadonlyMap<number, number>;

function actorsOf(pr: PrListItem): (GithubActor | null)[] {
  return [
    pr.author,
    pr.mergedBy,
    pr.firstResponse?.actor ?? null,
    ...pr.reviews.map((review) => review.reviewer),
  ];
}

async function upsertActors(
  deps: Pick<WorkerDeps, 'db' | 'clock'>,
  actors: Iterable<GithubActor | null>,
): Promise<ActorIds> {
  const unique = [...actors].filter((actor) => actor !== null);
  return upsertGithubActors(deps.db, { actors: unique, now: deps.clock.now() });
}

const personId = (ids: ActorIds, actor: GithubActor | null): number | null =>
  actor === null ? null : (ids.get(actor.id) ?? null);

function toPullRequestFacts(pr: PrListItem, ids: ActorIds): PullRequestFacts {
  const conventional = parseConventional(pr.title);
  return {
    number: pr.number,
    ghId: pr.ghId,
    nodeId: pr.nodeId,
    title: pr.title,
    bodyExcerpt: pr.bodyExcerpt,
    state: pr.state,
    isDraft: pr.isDraft,
    authorPersonId: personId(ids, pr.author),
    mergedByPersonId: personId(ids, pr.mergedBy),
    createdAt: pr.createdAt,
    updatedAtGh: pr.updatedAt,
    mergedAt: pr.mergedAt,
    closedAt: pr.closedAt,
    mergeCommitSha: pr.mergeCommitSha,
    baseRef: pr.baseRef,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    labels: pr.labels,
    convType: conventional?.type ?? null,
    convScope: conventional?.scope ?? null,
    firstResponseAt: pr.firstResponse?.at ?? null,
    firstResponderPersonId: personId(ids, pr.firstResponse?.actor ?? null),
    reviews: pr.reviews.map((review) => ({
      ghId: review.ghId,
      reviewerPersonId: personId(ids, review.reviewer),
      state: review.state,
      submittedAt: review.submittedAt,
      inlineCommentCount: review.inlineCommentCount,
      bodyLength: review.bodyLength,
      isSubstantive: review.isSubstantive,
    })),
    closingIssueNumbers: pr.closingIssues.map((issue) => issue.number),
  };
}

interface PullRequestIngest {
  count: number;
  isTruncated: boolean;
  /** Linked issues by number, with the GraphQL node id needed to fetch them. */
  issueNodes: Map<number, string>;
}

// Pages arrive newest-updated first, so stopping at MAX_PRS keeps the newest PRs.
async function ingestPullRequests(ctx: StageContext, repoId: number): Promise<PullRequestIngest> {
  const { deps, signal } = ctx;
  const repo = requireRepo(ctx);
  const maxPrs = deps.config.maxPrs;
  const result: PullRequestIngest = { count: 0, isTruncated: false, issueNodes: new Map() };

  // Full runs read every page. Incremental runs read pages (newest update first) until they
  // reach PRs last updated before the stored cursor minus the overlap (ARCHITECTURE §6); a retry
  // within the run starts from the same cursor, which only moves when the run completes.
  const since = isIncrementalRun(ctx) ? repo.prsCursor : null;
  for await (const fetched of fetchPullRequests(
    deps.github,
    { owner: repo.owner, name: repo.name },
    since,
    { signal },
  )) {
    if (result.count >= maxPrs) {
      result.isTruncated = true;
      break;
    }
    const page = fetched.slice(0, maxPrs - result.count);
    const ids = await upsertActors(deps, page.flatMap(actorsOf));
    await writePullRequests(deps.db, {
      repoId,
      prs: page.map((pr) => toPullRequestFacts(pr, ids)),
    });
    for (const pr of page) {
      for (const issue of pr.closingIssues) result.issueNodes.set(issue.number, issue.nodeId);
    }
    result.count += page.length;
    result.isTruncated = page.length < fetched.length;
    if (result.isTruncated) break;
    await ctx.progress({ done: result.count, total: null, label: 'Reading pull requests' });
  }
  return result;
}

// Files and commits of merged PRs that have none yet, or whose PR changed since.
async function ingestPrDetails(ctx: StageContext, repoId: number): Promise<void> {
  const { deps, signal } = ctx;
  let afterNumber = 0;
  let done = 0;
  for (;;) {
    const pending = await getPrsNeedingDetails(deps.db, {
      repoId,
      afterNumber,
      limit: DETAILS_PAGE_SIZE,
    });
    if (pending.length === 0) return;
    for await (const details of fetchPrDetails(
      deps.github,
      pending.map((pr) => pr.nodeId),
      { signal },
    )) {
      await writePrDetails(deps.db, { repoId, fetchedAt: deps.clock.now(), details });
      done += details.length;
      await ctx.progress({ done, total: null, label: 'Reading merged pull requests' });
    }
    afterNumber = pending[pending.length - 1]?.number ?? afterNumber;
  }
}

function toIssueFacts(issue: IssueRecord, ids: ActorIds): IssueFacts {
  return {
    number: issue.number,
    ghId: issue.ghId,
    title: issue.title,
    authorPersonId: personId(ids, issue.author),
    state: issue.state,
    stateReason: issue.stateReason,
    createdAt: issue.createdAt,
    closedAt: issue.closedAt,
    updatedAtGh: issue.updatedAt,
    commentCount: issue.commentCount,
    reactionCount: issue.reactionCount,
    participantCount: issue.participantCount,
    labels: issue.labels,
  };
}

async function ingestIssues(
  ctx: StageContext,
  repoId: number,
  issueNodes: ReadonlyMap<number, string>,
): Promise<void> {
  const { deps, signal } = ctx;
  let done = 0;
  for await (const issues of fetchIssues(deps.github, issueNodes.values(), { signal })) {
    const ids = await upsertActors(
      deps,
      issues.map((issue) => issue.author),
    );
    await writeIssues(deps.db, { repoId, issues: issues.map((issue) => toIssueFacts(issue, ids)) });
    done += issues.length;
    await ctx.progress({ done, total: issueNodes.size, label: 'Reading linked issues' });
  }
}

/**
 * Stage 4: pull requests with reviews, closing-issue links and first response; files and commits
 * of merged PRs; linked issues; then links commits to PRs (METRICS §2.4: merge commit, PR commit,
 * `(#N)` suffix). Actors seen on PRs, reviews and issues also refresh `people` by GitHub id.
 * Writes `pull_requests`, `pr_reviews`, `pr_files`, `pr_commits`, `pr_issue_links`, `issues`,
 * `people` and `commits.pr_number`. Everything is upserted or replaced per PR, so a retry after
 * a crash or a rate-limit delay converges; PR details already fetched are not fetched again.
 *
 * Issues are an optional sub-step: when GitHub answers with data we cannot use, the stage ends
 * `degraded` with `issues_unavailable` (ARCHITECTURE §4.2).
 */
export const fetchingGithub: StageFn = async (ctx) => {
  const { deps, run, log } = ctx;
  const repo = requireRepo(ctx);
  const warnings: RunWarning[] = [];

  await updateRunFields(deps.db, run.id, { githubSyncedAt: deps.clock.now() });
  const prs = await ingestPullRequests(ctx, repo.id);
  if (prs.isTruncated) {
    warnings.push({
      code: 'prs_truncated',
      message: 'Only the most recently updated pull requests were analyzed.',
      data: { max: deps.config.maxPrs },
    });
  }
  await ingestPrDetails(ctx, repo.id);

  try {
    await ingestIssues(ctx, repo.id, prs.issueNodes);
  } catch (error) {
    // Only data GitHub answered but we cannot use degrades the run; everything else (rate
    // limits, outages, auth, shutdown) goes through the stage wrapper like any other failure.
    if (!isAppError(error, 'GITHUB_BAD_RESPONSE') && !isAppError(error, 'GITHUB_NOT_FOUND')) {
      throw error;
    }
    log.warn({ err: error }, 'issues unavailable');
    warnings.push({
      code: 'issues_unavailable',
      message: 'Issue data could not be loaded.',
    });
  }

  const linked = await linkCommitsToPrs(deps.db, repo.id);
  log.info(
    { prs: prs.count, issues: prs.issueNodes.size, linkedCommits: linked },
    'github data synced',
  );
  return warnings.length > 0 ? { status: 'degraded', warnings } : { status: 'done' };
};
