import { closeDb, createDb, type Db } from '../client';
import { migrateDb } from './migrate';

/**
 * Opens the integration test database (`TEST_DATABASE_URL`) and applies pending migrations.
 * Call in `beforeAll` and close with `closeDb` in `afterAll`.
 */
export async function setupTestDb(): Promise<Db> {
  // biome-ignore lint/style/noProcessEnv: test helper; vitest.config.ts provides the URL
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  const db = createDb(url, { max: 2 });
  try {
    await migrateDb(db);
  } catch (error) {
    await closeDb(db);
    throw error;
  }
  return db;
}
