import { AppError, isAppError } from '@shiplog/core';
import type { GithubApi } from './api';
import { mapRepoMeta } from './map/repo';
import { REPO_ROUTE, RepoResponseSchema } from './queries/repo';
import type { FetchOptions, RepoMeta, RepoRef } from './types';

/**
 * Fetches repository metadata over REST with a conditional request, so an unchanged repository
 * costs no quota (`notModified`). A missing or inaccessible repository is `REPO_NOT_FOUND`.
 */
export async function fetchRepoMeta(
  api: GithubApi,
  repo: RepoRef,
  opts: FetchOptions,
): Promise<{ meta: RepoMeta; notModified: boolean }> {
  const etagKey = `GET /repos/${repo.owner}/${repo.name}`.toLowerCase();
  try {
    const { data, notModified } = await api.rest(
      REPO_ROUTE,
      { owner: repo.owner, repo: repo.name },
      RepoResponseSchema,
      { etagKey, signal: opts.signal },
    );
    return { meta: mapRepoMeta(data), notModified };
  } catch (error) {
    if (isAppError(error, 'GITHUB_NOT_FOUND')) {
      throw new AppError('REPO_NOT_FOUND', 'repository not found on github', { cause: error });
    }
    throw error;
  }
}
