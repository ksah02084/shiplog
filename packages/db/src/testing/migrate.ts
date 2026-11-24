import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type { Db } from '../client';
import { assertTestDatabase } from './guard';

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../migrations', import.meta.url));

/** Applies pending migrations to a test database. Production uses `pnpm db:migrate`. */
export async function migrateDb(db: Db): Promise<void> {
  await assertTestDatabase(db);
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
