import { AppError } from '@shiplog/core';
import { sql } from 'drizzle-orm';
import type { Db } from '../client';

/** Throws unless the connected database name ends in `_test`, so a wrong URL can never be wiped. */
export async function assertTestDatabase(db: Db): Promise<void> {
  const [database] = await db.execute<{ name: string }>(sql`select current_database() as name`);
  if (!database?.name.endsWith('_test')) {
    throw new AppError(
      'INTERNAL',
      'test helpers only run against a database whose name ends in _test',
      {
        details: { database: database?.name },
      },
    );
  }
}
