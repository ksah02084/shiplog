import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { pullRequests } from '../schema';

export interface PrToDetail {
  number: number;
  nodeId: string;
}

/**
 * Merged PRs whose files and commits are missing or older than the PR's last update, in number
 * order after `afterNumber`. Keyset-paged so a large repository is never loaded at once.
 */
export async function getPrsNeedingDetails(
  db: Db,
  input: { repoId: number; afterNumber: number; limit: number },
): Promise<PrToDetail[]> {
  return db
    .select({ number: pullRequests.number, nodeId: pullRequests.nodeId })
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.repoId, input.repoId),
        eq(pullRequests.state, 'merged'),
        gt(pullRequests.number, input.afterNumber),
        or(
          isNull(pullRequests.detailsFetchedAt),
          sql`${pullRequests.detailsFetchedAt} < ${pullRequests.updatedAtGh}`,
        ),
      ),
    )
    .orderBy(asc(pullRequests.number))
    .limit(input.limit);
}
