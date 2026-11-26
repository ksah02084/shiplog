import type { GithubApi } from '@shiplog/github';

export interface GithubCall {
  kind: 'graphql' | 'rest';
  /** GraphQL operation name, or the REST route. */
  operation: string;
  /** How many calls of this operation happened before this one. */
  index: number;
}

/**
 * Wraps a `GithubApi` so a test can inject failures or gate calls: `before` runs ahead of every
 * call and may throw or wait. `renameRepo` answers requests for another name with the real one,
 * the way GitHub follows a renamed repository.
 */
export function wrapGithub(
  base: GithubApi,
  opts: {
    before?: (
      call: GithubCall,
      callOpts: { signal?: AbortSignal } | undefined,
    ) => Promise<void> | void;
    renameRepo?: { from: string; to: string };
  },
): GithubApi {
  const counts = new Map<string, number>();
  const note = async (
    kind: GithubCall['kind'],
    operation: string,
    callOpts: { signal?: AbortSignal } | undefined,
  ) => {
    const index = counts.get(operation) ?? 0;
    counts.set(operation, index + 1);
    await opts.before?.({ kind, operation, index }, callOpts);
  };
  const rename = (params: Record<string, unknown>) => {
    const { renameRepo } = opts;
    return renameRepo && params.repo === renameRepo.from
      ? { ...params, repo: renameRepo.to }
      : params;
  };
  return {
    async graphql(query, vars, schema, callOpts) {
      await note('graphql', /^\s*query\s+(\w+)/.exec(query)?.[1] ?? 'unknown', callOpts);
      return base.graphql(query, vars, schema, callOpts);
    },
    async rest(route, params, schema, callOpts) {
      await note('rest', route, callOpts);
      return base.rest(route, rename(params), schema, callOpts);
    },
  };
}
