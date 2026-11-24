import { eq } from 'drizzle-orm';
import type { Db } from '../client';
import { people, repos, runs } from '../schema';

/**
 * Overwrites columns of a run, the way the worker would as a pipeline advances. For end-to-end
 * tests that drive the progress page; the web app itself never updates runs.
 */
export async function updateRun(
  db: Db,
  runId: string,
  patch: Partial<typeof runs.$inferInsert>,
): Promise<void> {
  await db.update(runs).set(patch).where(eq(runs.id, runId));
}

/** Deletes a run and, by cascade, everything it owns. For end-to-end tests that create runs. */
export async function deleteRun(db: Db, runId: string): Promise<void> {
  await db.delete(runs).where(eq(runs.id, runId));
}

/** Sets a person's display name (tests of how untrusted names are drawn). */
export async function setPersonDisplayName(db: Db, personId: number, displayName: string) {
  await db.update(people).set({ displayName }).where(eq(people.id, personId));
}

/** Sets a repository's description, found by its current name. */
export async function setRepoDescription(db: Db, name: string, description: string | null) {
  await db.update(repos).set({ description }).where(eq(repos.name, name));
}

/** Marks a repository private or public, found by its current name. */
export async function setRepoPrivacy(db: Db, name: string, isPrivate: boolean) {
  await db.update(repos).set({ isPrivate }).where(eq(repos.name, name));
}
