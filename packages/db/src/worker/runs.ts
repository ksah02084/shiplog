import { eq } from 'drizzle-orm';
import type { Db } from '../client';
import { repos, runs } from '../schema';

/** A `runs` row as the worker sees it. */
export type RunRecord = typeof runs.$inferSelect;
/** A `repos` row as the worker sees it. */
export type RepoRecord = typeof repos.$inferSelect;

/** The full run row, or null when it does not exist (for example, deleted by retention). */
export async function getRunRecord(db: Db, runId: string): Promise<RunRecord | null> {
  const [row] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  return row ?? null;
}

/** The full repository row, or null. */
export async function getRepoRecord(db: Db, repoId: number): Promise<RepoRecord | null> {
  const [row] = await db.select().from(repos).where(eq(repos.id, repoId)).limit(1);
  return row ?? null;
}
