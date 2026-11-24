import { sql } from 'drizzle-orm';
import type { Db } from '../client';

/**
 * Retention (ARCHITECTURE §6): keeps the newest `retention` completed (`ready` or `partial`) runs
 * of a repository and deletes the older ones; per-run tables cascade. The run the repository
 * currently serves (`current_run_id`) is never deleted. Returns how many runs were removed.
 */
export async function deleteExpiredRuns(
  db: Db,
  input: { repoId: number; retention: number },
): Promise<number> {
  const result = await db.execute(sql`
    delete from runs
    where repo_id = ${input.repoId}
      and status in ('ready', 'partial')
      and id not in (
        select id from runs
        where repo_id = ${input.repoId} and status in ('ready', 'partial')
        order by finished_at desc, id desc
        limit ${input.retention}
      )
      and id is distinct from (select current_run_id from repos where id = ${input.repoId})
  `);
  return result.count;
}
