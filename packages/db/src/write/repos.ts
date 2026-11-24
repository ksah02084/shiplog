import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { repoNames, repos, runs } from '../schema';

export interface RepoMetaInput {
  id: number;
  nodeId: string;
  owner: string;
  name: string;
  defaultBranch: string;
  isPrivate: boolean;
  isFork: boolean;
  isArchived: boolean;
  description: string | null;
  sizeKb: number;
  primaryLanguage: string | null;
  createdAt: Date;
  pushedAt: Date | null;
}

/**
 * Inserts or refreshes a repository by its GitHub id and records every name it answers to
 * (`repo_names`, including the name that was requested). A name that an older row still holds
 * (the other repository was renamed or deleted) is released first, so the unique name index
 * cannot reject the upsert. `current_run_id`, cursors and hashes are never touched here.
 */
export async function upsertRepo(
  db: Db,
  input: { meta: RepoMetaInput; requested: { owner: string; name: string }; now: Date },
): Promise<void> {
  const { meta, now } = input;
  await db.transaction(async (tx) => {
    await tx
      .update(repos)
      .set({ name: sql`${repos.name} || '~' || ${repos.id}::text`, updatedAt: now })
      .where(
        and(
          ne(repos.id, meta.id),
          sql`${repos.ownerLower} = lower(${meta.owner})`,
          sql`${repos.nameLower} = lower(${meta.name})`,
        ),
      );
    const values = {
      nodeId: meta.nodeId,
      owner: meta.owner,
      name: meta.name,
      defaultBranch: meta.defaultBranch,
      isPrivate: meta.isPrivate,
      isFork: meta.isFork,
      isArchived: meta.isArchived,
      description: meta.description,
      sizeKb: meta.sizeKb,
      primaryLanguage: meta.primaryLanguage,
      ghCreatedAt: meta.createdAt,
      ghPushedAt: meta.pushedAt,
      updatedAt: now,
    };
    await tx
      .insert(repos)
      .values({ id: meta.id, ...values, createdAt: now })
      .onConflictDoUpdate({ target: repos.id, set: values });

    const names = new Map(
      [meta, input.requested].map(({ owner, name }) => [
        `${owner.toLowerCase()}/${name.toLowerCase()}`,
        { ownerLower: owner.toLowerCase(), nameLower: name.toLowerCase() },
      ]),
    );
    await tx
      .insert(repoNames)
      .values([...names.values()].map((n) => ({ ...n, repoId: meta.id, lastSeenAt: now })))
      .onConflictDoUpdate({
        target: [repoNames.ownerLower, repoNames.nameLower],
        set: { repoId: meta.id, lastSeenAt: now },
      });
  });
}

/** Versions and HEAD-file hashes the stored `commits` / `file_changes` were computed with. */
export interface RepoScanMeta {
  classifierVersion: number;
  sweepVersion: number;
  gitattributesHash: string;
  mailmapHash: string;
  blameIgnoreHash: string;
  classifyPathsHash: string;
}

export async function updateRepoScanMeta(
  db: Db,
  repoId: number,
  meta: RepoScanMeta,
  now: Date,
): Promise<void> {
  await db
    .update(repos)
    .set({
      classifierVersion: meta.classifierVersion,
      sweepVersion: meta.sweepVersion,
      gitattributesHash: meta.gitattributesHash,
      mailmapHash: meta.mailmapHash,
      blameIgnoreHash: meta.blameIgnoreHash,
      classifyPathsHash: meta.classifyPathsHash,
      updatedAt: now,
    })
    .where(eq(repos.id, repoId));
}

/**
 * Marks a known repository private after GitHub reported it private while private repositories are
 * not allowed, or after it stopped answering (deleted, or the token lost access). Every public
 * read and image filters on `is_private`, so the data stays but is hidden at once from profiles,
 * totals, search, images and search engines; nothing is deleted. A repository that is not stored
 * yet is left alone (nothing was ever shown). Returns how many repositories were marked.
 */
export async function markRepoHidden(
  db: Db,
  target: { repoId: number } | { owner: string; name: string },
  now: Date,
): Promise<number> {
  const match =
    'repoId' in target
      ? eq(repos.id, target.repoId)
      : inArray(
          repos.id,
          db
            .select({ id: repoNames.repoId })
            .from(repoNames)
            .where(
              and(
                eq(repoNames.ownerLower, target.owner.toLowerCase()),
                eq(repoNames.nameLower, target.name.toLowerCase()),
              ),
            ),
        );
  const rows = await db
    .update(repos)
    .set({ isPrivate: true, updatedAt: now })
    .where(and(match, eq(repos.isPrivate, false)))
    .returning({ id: repos.id });
  return rows.length;
}

export interface DeletedRepo {
  kind: 'deleted';
  /** Runs of the repository that went with it (their `run_*` rows cascade). */
  runs: number;
  /** Cached conditional-request entries removed. */
  etags: number;
}

export interface RepoHasActiveRuns {
  kind: 'active';
  runs: { id: string; status: string }[];
}

/**
 * Deletes a repository and everything scoped to it in one transaction: every repo-scoped table
 * and every `run_*` table cascades from `repos` / `runs` (DATA_MODEL §0). Runs that were queued
 * under one of its names but never attached are removed too, and so are the `http_etags` entries
 * of its names. Global tables (`people`, `email_resolutions`) are untouched.
 *
 * It first takes the per-name advisory locks `requestAnalysis` takes (`hashtextextended` of the
 * requested key, in sorted order), so no run can be requested for any name of the repository
 * between the check and the delete. Without `force`, a queued or running run (attached to the
 * repository, or still unattached under one of its names) makes it return `active` and delete
 * nothing. `beforeDelete` runs after the checks and inside the transaction, holding the locks: if
 * it throws, nothing is deleted (the CLI removes the clone there, so rows never outlive a failed
 * removal of the clone).
 */
export async function deleteRepo(
  db: Db,
  input: { repoId: number; force?: boolean; beforeDelete?: () => Promise<void> },
): Promise<DeletedRepo | RepoHasActiveRuns> {
  return db.transaction(async (tx) => {
    const names = await tx
      .select({ owner: repoNames.ownerLower, name: repoNames.nameLower })
      .from(repoNames)
      .where(eq(repoNames.repoId, input.repoId));
    const [repo] = await tx
      .select({ owner: repos.ownerLower, name: repos.nameLower })
      .from(repos)
      .where(eq(repos.id, input.repoId));
    const keys = [
      ...new Set([...names, ...(repo ? [repo] : [])].map((n) => `${n.owner}/${n.name}`)),
    ].sort();
    for (const key of keys) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    }

    if (!input.force) {
      const active = await tx
        .select({ id: runs.id, status: runs.status })
        .from(runs)
        .where(
          and(
            inArray(runs.status, ['queued', 'running']),
            or(
              eq(runs.repoId, input.repoId),
              keys.length > 0 ? inArray(runs.requestedKey, keys) : undefined,
            ),
          ),
        );
      if (active.length > 0) return { kind: 'active' as const, runs: active };
    }
    await input.beforeDelete?.();

    let etags = 0;
    if (keys.length > 0) {
      const removed = await tx.execute(
        sql`delete from http_etags where key in (${sql.join(
          keys.map((key) => sql`${`get /repos/${key}`}`),
          sql`, `,
        )})`,
      );
      etags = removed.count;
    }
    const [{ n } = { n: 0 }] = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from runs where repo_id = ${input.repoId}`,
    );
    if (keys.length > 0) {
      await tx.execute(
        sql`delete from runs where repo_id is null and requested_key in (${sql.join(
          keys.map((key) => sql`${key}`),
          sql`, `,
        )})`,
      );
    }
    await tx.delete(repos).where(eq(repos.id, input.repoId));
    return { kind: 'deleted' as const, runs: n, etags };
  });
}
