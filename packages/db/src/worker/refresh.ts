import { sql } from 'drizzle-orm';
import type { Db } from '../client';

export interface DueRepo {
  id: number;
  owner: string;
  name: string;
}

/**
 * Repositories whose live run finished before `olderThan` and no later than `cooldownBefore` (so
 * `requestAnalysis` would not answer "cooldown", and a repository inside its cooldown cannot take
 * the slots of later ones), and that have no run at all (active or not) newer than `olderThan`,
 * oldest first. The second condition keeps a repository whose refreshes keep
 * failing from being requested again every tick: it is retried once per interval. Private
 * repositories are left out unless `includePrivate` (they are also what `markRepoHidden` flags
 * when a repository vanished, and a refresh of those can only fail).
 */
export async function listReposDueForRefresh(
  db: Db,
  input: { olderThan: Date; cooldownBefore: Date; includePrivate: boolean; limit: number },
): Promise<DueRepo[]> {
  const olderThan = input.olderThan.toISOString();
  const cooldownBefore = input.cooldownBefore.toISOString();
  const rows = await db.execute<{ id: number; owner: string; name: string }>(sql`
    select r.id::int as id, r.owner, r.name
    from repos r
    join runs cur on cur.id = r.current_run_id
    where cur.finished_at < ${olderThan}::timestamptz
      and cur.finished_at <= ${cooldownBefore}::timestamptz
      ${input.includePrivate ? sql`` : sql`and not r.is_private`}
      and not exists (
        select 1 from runs x
        where x.repo_id = r.id
          and (x.status in ('queued', 'running') or x.created_at >= ${olderThan}::timestamptz))
    order by cur.finished_at, r.id
    limit ${input.limit}
  `);
  return [...rows];
}

/** Queued plus running runs: what `MAX_ACTIVE_RUNS` limits. */
export async function countActiveRuns(db: Db): Promise<number> {
  const [row] = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from runs where status in ('queued', 'running')`,
  );
  return row?.n ?? 0;
}
