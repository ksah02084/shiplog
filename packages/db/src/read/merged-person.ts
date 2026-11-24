import { sql } from 'drizzle-orm';
import type { Db } from '../client';

/** A merge chain is flat in practice (a merge repoints earlier merges); this bounds a corrupt one. */
const MAX_CHAIN_LENGTH = 16;

/**
 * The person an id finally stands for: itself when it was never merged, otherwise the end of its
 * `merged_into_person_id` chain (ROADMAP Task 16). Null for an unknown id and for a chain that
 * loops or is longer than 16 links, which a caller treats as "no such person".
 */
export async function resolveCanonicalPersonId(db: Db, personId: number): Promise<number | null> {
  const rows = await db.execute<{ id: number }>(sql`
    with recursive chain as (
      select id, merged_into_person_id as next, 0 as depth from people where id = ${personId}
      union all
      select p.id, p.merged_into_person_id, c.depth + 1
      from chain c join people p on p.id = c.next
      where c.depth < ${MAX_CHAIN_LENGTH}
    )
    select id::int as id from chain where next is null order by depth desc limit 1
  `);
  return rows[0]?.id ?? null;
}
