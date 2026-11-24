import { sql } from 'drizzle-orm';
import type { Db } from '../client';
import { assertTestDatabase } from './guard';
import { SEED_APPLICATION_NAME } from './seed-large';

/** A reset that cannot get its table locks in this time fails, instead of hanging a hook. */
const RESET_LOCK_TIMEOUT = '20s';

/**
 * Empties the tables a test touched and restarts their identity counters, in one
 * `TRUNCATE ... RESTART IDENTITY CASCADE`. A table is included when it holds rows or when its
 * identity sequence was used (rows may have been deleted again); the rest are already pristine,
 * so skipping them keeps a reset cheap on a schema with dozens of tables. Refuses to run unless
 * the database name ends in `_test`. A lock timeout keeps the TRUNCATE from waiting forever on another session. Drizzle's migrations table lives in the `drizzle` schema and
 * is left alone.
 */
export async function resetDb(db: Db): Promise<void> {
  await assertTestDatabase(db);
  // A large seed left running by a file that timed out (its client is gone, its backend is not)
  // would hold locks that block the TRUNCATE below: stop it first.
  await db.execute(sql`
    select pg_terminate_backend(pid) from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid()
      and application_name = ${SEED_APPLICATION_NAME}`);
  const tables = await db.execute<{ name: string }>(
    sql`select tablename as name from pg_tables where schemaname = 'public' order by 1`,
  );
  if (tables.length === 0) return;

  // One round trip: which tables have rows, and which have a used identity sequence.
  const nonEmpty = sql.join(
    tables.map(
      (table) =>
        sql`select ${table.name}::text as name where exists (select 1 from ${sql.identifier(table.name)})`,
    ),
    sql` union `,
  );
  const dirty = await db.execute<{ name: string }>(sql`
    ${nonEmpty}
    union
    select c.table_name::text as name
    from information_schema.columns c
    join pg_sequences s
      on s.schemaname = 'public'
     and s.sequencename = split_part(
           pg_get_serial_sequence(format('%I.%I', c.table_schema, c.table_name), c.column_name), '.', 2)
    where c.table_schema = 'public' and c.is_identity = 'YES' and s.last_value is not null
  `);
  if (dirty.length === 0) return;
  const names = sql.join(
    dirty.map((table) => sql.identifier(table.name)),
    sql`, `,
  );
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('lock_timeout', ${RESET_LOCK_TIMEOUT}, true)`);
    await tx.execute(sql`truncate table ${names} restart identity cascade`);
  });
}
