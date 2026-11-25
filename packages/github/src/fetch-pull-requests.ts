import { AppError, mapConcurrent } from '@shiplog/core';
import type { GithubApi } from './api';
import { mapPullRequest } from './map/pull-request';
import {
  PR_COMMENTS_PAGE_COST,
  PR_COMMENTS_PAGE_QUERY,
  PR_PAGE_SIZE,
  PR_REVIEWS_PAGE_COST,
  PR_REVIEWS_PAGE_QUERY,
  PrCommentsPageSchema,
  PrReviewsPageSchema,
  PULL_REQUESTS_PAGE_COST,
  PULL_REQUESTS_PAGE_QUERY,
  type PullRequestNode,
  type PullRequestsPage,
  PullRequestsPageSchema,
} from './queries/pull-requests';
import type { FetchOptions, PrListItem, RepoRef } from './types';

/** Overlap re-read below the cursor so PRs updated while the last run was ingesting are not missed. */
export const PR_CURSOR_OVERLAP_MS = 10 * 60 * 1000;

const NESTED_CONCURRENCY = 2;

// A PR with more reviews than fit in the first page gets the rest through `node(id)` pages.
async function withAllReviews(
  api: GithubApi,
  node: PullRequestNode,
  signal: AbortSignal,
): Promise<PullRequestNode> {
  let { pageInfo, nodes } = node.reviews;
  while (pageInfo.hasNextPage && pageInfo.endCursor) {
    const page = await api.graphql(
      PR_REVIEWS_PAGE_QUERY,
      { id: node.id, after: pageInfo.endCursor },
      PrReviewsPageSchema,
      { signal, estimatedCost: PR_REVIEWS_PAGE_COST },
    );
    if (!page.node) break;
    nodes = [...nodes, ...page.node.reviews.nodes];
    pageInfo = page.node.reviews.pageInfo;
  }
  return { ...node, reviews: { pageInfo, nodes } };
}

// The first response is the earliest qualifying review or comment (METRICS §5.3). Comments are
// oldest first, so more are only needed while no qualifying responder is known yet, or while the
// loaded comments are all older than the best candidate found so far.
async function withEnoughComments(
  api: GithubApi,
  node: PullRequestNode,
  repoFullName: string,
  signal: AbortSignal,
): Promise<PullRequestNode> {
  let current = node;
  for (;;) {
    const { pageInfo, nodes } = current.comments;
    if (!pageInfo.hasNextPage || !pageInfo.endCursor) return current;
    const first = mapPullRequest(current, repoFullName).firstResponse;
    const lastCommentAt = nodes.at(-1)?.createdAt;
    if (first && lastCommentAt && lastCommentAt.getTime() >= first.at.getTime()) return current;
    const page = await api.graphql(
      PR_COMMENTS_PAGE_QUERY,
      { id: node.id, after: pageInfo.endCursor },
      PrCommentsPageSchema,
      { signal, estimatedCost: PR_COMMENTS_PAGE_COST },
    );
    if (!page.node) return current;
    current = {
      ...current,
      comments: {
        pageInfo: page.node.comments.pageInfo,
        nodes: [...nodes, ...page.node.comments.nodes],
      },
    };
  }
}

/**
 * Streams pull requests, 25 per page, most recently updated first (ARCHITECTURE §6-7). With
 * `since` (the stored cursor), stops after the page that reaches PRs last updated more than 10
 * minutes before it; callers upsert, so the overlap is harmless. Every PR carries all its reviews
 * and enough comments to determine its first response. Callers enforce `MAX_PRS` by ceasing to
 * iterate.
 */
export async function* fetchPullRequests(
  api: GithubApi,
  repo: RepoRef,
  since: Date | null,
  opts: FetchOptions,
): AsyncGenerator<PrListItem[]> {
  const { signal } = opts;
  const cutoff = since ? since.getTime() - PR_CURSOR_OVERLAP_MS : null;
  let after: string | null = null;
  for (;;) {
    const page: PullRequestsPage = await api.graphql(
      PULL_REQUESTS_PAGE_QUERY,
      { owner: repo.owner, name: repo.name, first: PR_PAGE_SIZE, after },
      PullRequestsPageSchema,
      { signal, estimatedCost: PULL_REQUESTS_PAGE_COST },
    );
    const { repository } = page;
    if (!repository) throw new AppError('REPO_NOT_FOUND', 'repository not found on github');
    const { nodes, pageInfo } = repository.pullRequests;

    const fresh = cutoff === null ? nodes : nodes.filter((pr) => pr.updatedAt.getTime() >= cutoff);
    const items = await mapConcurrent(
      fresh,
      NESTED_CONCURRENCY,
      async (pr) => {
        const withReviews = await withAllReviews(api, pr, signal);
        const complete = await withEnoughComments(
          api,
          withReviews,
          repository.nameWithOwner,
          signal,
        );
        return mapPullRequest(complete, repository.nameWithOwner);
      },
      { signal },
    );
    if (items.length > 0) yield items;

    const reachedCursor = fresh.length < nodes.length;
    if (reachedCursor || !pageInfo.hasNextPage || !pageInfo.endCursor) return;
    after = pageInfo.endCursor;
  }
}
