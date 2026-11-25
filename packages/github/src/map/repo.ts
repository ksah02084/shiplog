import type { RepoResponse } from '../queries/repo';
import type { RepoMeta } from '../types';

export function mapRepoMeta(repo: RepoResponse): RepoMeta {
  return {
    id: repo.id,
    nodeId: repo.node_id,
    owner: repo.owner.login,
    name: repo.name,
    defaultBranch: repo.default_branch,
    isPrivate: repo.private,
    isFork: repo.fork,
    isArchived: repo.archived,
    description: repo.description,
    sizeKb: repo.size,
    primaryLanguage: repo.language,
    createdAt: repo.created_at,
    pushedAt: repo.pushed_at,
  };
}
