import { batched } from '@shiplog/core';
import type { GithubApi } from './api';
import { mapIssue } from './map/issue';
import { ISSUES_BATCH_SIZE, ISSUES_COST, ISSUES_QUERY, IssuesSchema } from './queries/issues';
import type { FetchOptions, IssueRecord } from './types';

/**
 * Streams issues given by GraphQL node id, 50 per query. Only issues linked from fetched PRs are
 * needed (ARCHITECTURE §6); ids GitHub no longer returns are absent from the output.
 */
export async function* fetchIssues(
  api: GithubApi,
  nodeIds: Iterable<string>,
  opts: FetchOptions,
): AsyncGenerator<IssueRecord[]> {
  for await (const ids of batched(nodeIds, ISSUES_BATCH_SIZE)) {
    const page = await api.graphql(ISSUES_QUERY, { ids }, IssuesSchema, {
      signal: opts.signal,
      estimatedCost: ISSUES_COST,
    });
    yield page.nodes.filter((node) => node !== null).map(mapIssue);
  }
}
