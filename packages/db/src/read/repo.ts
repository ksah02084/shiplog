import { and, eq } from 'drizzle-orm';
import type { Db } from '../client';
import { repoNames, repos } from '../schema';

/** A repository as the pages need it, with the run its pages read from. */
export interface RepoRef {
  id: number;
  /** Canonical casing; a requested name that differs only in case is not a rename. */
  owner: string;
  name: string;
  description: string | null;
  primaryLanguage: string | null;
  isPrivate: boolean;
  isArchived: boolean;
  isFork: boolean;
  /** The live run (`repos.current_run_id`), or null before any run has completed. */
  liveRunId: string | null;
}

/**
 * Resolves a requested `owner/name` to its repository through `repo_names`, which keeps every
 * name the repository has carried, so a renamed repository answers to its old and new addresses.
 * The caller compares the returned canonical name with the requested one to redirect. Null when
 * the name was never analyzed. Names compare case-insensitively.
 */
export async function resolveRepo(
  db: Db,
  key: { owner: string; name: string },
): Promise<RepoRef | null> {
  const [row] = await db
    .select({
      id: repos.id,
      owner: repos.owner,
      name: repos.name,
      description: repos.description,
      primaryLanguage: repos.primaryLanguage,
      isPrivate: repos.isPrivate,
      isArchived: repos.isArchived,
      isFork: repos.isFork,
      liveRunId: repos.currentRunId,
    })
    .from(repoNames)
    .innerJoin(repos, eq(repos.id, repoNames.repoId))
    .where(
      and(
        eq(repoNames.ownerLower, key.owner.toLowerCase()),
        eq(repoNames.nameLower, key.name.toLowerCase()),
      ),
    )
    .limit(1);
  return row ?? null;
}
