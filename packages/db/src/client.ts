import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PostgresJsDatabase<typeof schema> & { $client: postgres.Sql };

/** Opens a pooled Postgres connection. The pool connects lazily on first query. */
export function createDb(url: string, opts: { max?: number } = {}): Db {
  const client = postgres(url, {
    max: opts.max ?? 10,
    // Hide NOTICE chatter such as TRUNCATE cascade messages.
    connection: { client_min_messages: 'warning' },
  });
  return drizzle(client, { schema, casing: 'snake_case' });
}

/** Closes the connection pool, waiting up to 5 seconds for in-flight queries to finish. */
export async function closeDb(db: Db): Promise<void> {
  await db.$client.end({ timeout: 5 });
}
