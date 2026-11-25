import { batched, mapConcurrent } from '@shiplog/core';
import type { GithubApi } from './api';
import { mapPrDetails } from './map/pr-details';
import {
  type CommitsConnection,
  type FilesConnection,
  PR_COMMITS_PAGE_COST,
  PR_COMMITS_PAGE_QUERY,
  PR_DETAILS_BATCH_SIZE,
  PR_DETAILS_COST,
  PR_DETAILS_QUERY,
  PR_FILES_PAGE_COST,
  PR_FILES_PAGE_QUERY,
  PrCommitsPageSchema,
  type PrDetailsNode,
  PrDetailsSchema,
  PrFilesPageSchema,
} from './queries/pr-details';
import type { FetchOptions, PrDetails } from './types';

const NESTED_CONCURRENCY = 2;

async function allFiles(api: GithubApi, node: PrDetailsNode, signal: AbortSignal) {
  let files: FilesConnection = node.files;
  const nodes = [...files.nodes];
  while (files.pageInfo.hasNextPage && files.pageInfo.endCursor) {
    const page = await api.graphql(
      PR_FILES_PAGE_QUERY,
      { id: node.id, filesAfter: files.pageInfo.endCursor },
      PrFilesPageSchema,
      { signal, estimatedCost: PR_FILES_PAGE_COST },
    );
    if (!page.node) break;
    files = page.node.files;
    nodes.push(...files.nodes);
  }
  return nodes;
}

async function allCommits(api: GithubApi, node: PrDetailsNode, signal: AbortSignal) {
  let commits: CommitsConnection = node.commits;
  const nodes = [...commits.nodes];
  while (commits.pageInfo.hasNextPage && commits.pageInfo.endCursor) {
    const page = await api.graphql(
      PR_COMMITS_PAGE_QUERY,
      { id: node.id, commitsAfter: commits.pageInfo.endCursor },
      PrCommitsPageSchema,
      { signal, estimatedCost: PR_COMMITS_PAGE_COST },
    );
    if (!page.node) break;
    commits = page.node.commits;
    nodes.push(...commits.nodes);
  }
  return nodes;
}

/**
 * Streams files and commits (with author account ids) of pull requests given by GraphQL node id,
 * 20 per query; PRs with more than 100 files or commits are paged through `node(id)`. PRs GitHub
 * no longer returns (deleted) are absent from the output.
 */
export async function* fetchPrDetails(
  api: GithubApi,
  nodeIds: Iterable<string>,
  opts: FetchOptions,
): AsyncGenerator<PrDetails[]> {
  const { signal } = opts;
  for await (const ids of batched(nodeIds, PR_DETAILS_BATCH_SIZE)) {
    const page = await api.graphql(PR_DETAILS_QUERY, { ids }, PrDetailsSchema, {
      signal,
      estimatedCost: PR_DETAILS_COST,
    });
    const found = page.nodes.filter((node) => node !== null);
    const details = await mapConcurrent(
      found,
      NESTED_CONCURRENCY,
      async (node) =>
        mapPrDetails({
          ...node,
          files: { ...node.files, nodes: await allFiles(api, node, signal) },
          commits: { ...node.commits, nodes: await allCommits(api, node, signal) },
        }),
      { signal },
    );
    yield details;
  }
}
