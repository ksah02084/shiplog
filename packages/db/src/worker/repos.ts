import { and, eq } from 'drizzle-orm';
import type { Db } from '../client';
import { repoNames, repos } from '../schema';
import type { RepoRecord } from './runs';

/**
 * The stored repository that answers to `owner/name`, including every name it ever had (a rename
 * leads to the same repository), or null.
 */
export async function findRepoByName(
  db: Db,
  input: { owner: string; name: string },
): Promise<RepoRecord | null> {
  const [row] = await db
    .select({ repo: repos })
    .from(repoNames)
    .innerJoin(repos, eq(repos.id, repoNames.repoId))
    .where(
      and(
        eq(repoNames.ownerLower, input.owner.toLowerCase()),
        eq(repoNames.nameLower, input.name.toLowerCase()),
      ),
    )
    .limit(1);
  return row?.repo ?? null;
}
