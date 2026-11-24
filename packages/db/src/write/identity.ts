import type {
  AliasDraft,
  GithubActor,
  IdentityResolution,
  PersonDraft,
  ResolutionDraft,
} from '@shiplog/core';
import { AppError, batched, displayNameFor } from '@shiplog/core';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { emailResolutions, people, personAliases } from '../schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const BATCH_SIZE = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Serializes identity writes: `people` is global, so concurrent runs could deadlock on rows. */
const IDENTITY_LOCK_KEY = 5_001_001;

/** How long a cached email resolution stays valid (DATA_MODEL §3 `email_resolutions`). */
export const RESOLVED_TTL_DAYS = 180;
export const NOT_FOUND_TTL_DAYS = 30;

/** Cache expiry for a resolution checked at `now`. */
export function resolutionExpiry(status: ResolutionDraft['status'], now: Date): Date {
  const days = status === 'resolved' ? RESOLVED_TTL_DAYS : NOT_FOUND_TTL_DAYS;
  return new Date(now.getTime() + days * DAY_MS);
}

/**
 * Persists an identity resolution for one repository in a single transaction: people (global),
 * the repository's aliases, and the global email resolution cache. Idempotent.
 * `resolution.aliases` must be the repository's full alias set: aliases not in it are deleted.
 */
export async function writeIdentityResolution(
  db: Db,
  input: { repoId: number; resolution: IdentityResolution; now: Date },
): Promise<void> {
  const { repoId, resolution, now } = input;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${IDENTITY_LOCK_KEY}::bigint)`);
    const claimed = await promoteUnlinkedPeople(tx, resolution.people, now);
    const personIds = await upsertPeople(tx, resolution.people, now);
    await mergeUnlinkedPeople(tx, claimed, personIds, now);
    await replaceRepoAliases(tx, repoId, resolution.aliases, personIds);
    await upsertEmailResolutions(tx, resolution.resolutions, now);
  });
}

interface Claim {
  /** Draft key of the linked person that absorbs the rows. */
  key: string;
  githubUserId: number;
  kind: PersonDraft['kind'];
  /** Unlinked rows (ascending id) stored earlier under one of the draft's `absorbsUnlinkedKeys`. */
  rows: number[];
  isPromoted: boolean;
}

/**
 * First half of the unlinked-to-linked upgrade (ROADMAP Task 16). For each linked draft, in
 * GitHub id order, finds the live unlinked rows stored under the keys it absorbs (a row goes to
 * the first draft that names it). When no `people` row has the draft's GitHub id yet and exactly
 * one unlinked row matches, that row is promoted in place: it gets the GitHub id and keeps its
 * id, so every alias, run and `~<id>` link that mentions it stays valid. Every other match is
 * left for `mergeUnlinkedPeople`. Idempotent: a promoted row no longer has an unlinked key and a
 * merged row is no longer live, so a repeat finds nothing.
 */
async function promoteUnlinkedPeople(
  tx: Tx,
  drafts: readonly PersonDraft[],
  now: Date,
): Promise<Claim[]> {
  const linked = drafts
    .filter((draft) => draft.githubUserId !== null && draft.absorbsUnlinkedKeys.length > 0)
    .sort((a, b) => (a.githubUserId as number) - (b.githubUserId as number));
  const keys = [...new Set(linked.flatMap((draft) => draft.absorbsUnlinkedKeys))];
  const idByKey = new Map<string, number>();
  for await (const batch of batched(keys, BATCH_SIZE)) {
    const rows = await tx
      .select({ id: people.id, key: people.unlinkedKey })
      .from(people)
      .where(
        and(
          inArray(people.unlinkedKey, batch),
          isNull(people.githubUserId),
          isNull(people.mergedIntoPersonId),
        ),
      );
    for (const row of rows) idByKey.set(row.key as string, row.id);
  }
  if (idByKey.size === 0) return [];

  const taken = new Set<number>();
  const claims: Claim[] = [];
  for (const draft of linked) {
    const rows = [...new Set(draft.absorbsUnlinkedKeys.flatMap((key) => idByKey.get(key) ?? []))]
      .filter((id) => !taken.has(id))
      .sort((a, b) => a - b);
    if (rows.length === 0) continue;
    for (const id of rows) taken.add(id);
    claims.push({
      key: draft.key,
      githubUserId: draft.githubUserId as number,
      kind: draft.kind,
      rows,
      isPromoted: false,
    });
  }

  const hasLinkedRow = new Set<number>();
  for await (const batch of batched(
    claims.map((claim) => claim.githubUserId),
    BATCH_SIZE,
  )) {
    const rows = await tx
      .select({ githubUserId: people.githubUserId })
      .from(people)
      .where(inArray(people.githubUserId, batch));
    for (const row of rows) hasLinkedRow.add(row.githubUserId as number);
  }
  for (const claim of claims) {
    const [only] = claim.rows;
    if (hasLinkedRow.has(claim.githubUserId) || claim.rows.length !== 1 || only === undefined) {
      continue;
    }
    await tx
      .update(people)
      .set({
        githubUserId: claim.githubUserId,
        kind: claim.kind,
        unlinkedKey: null,
        updatedAt: now,
      })
      .where(eq(people.id, only));
    claim.isPromoted = true;
  }
  return claims;
}

/**
 * Second half of the upgrade: the rows that were not promoted point to the linked person
 * (`merged_into_person_id`), and every alias, in any repository, that pointed to them is
 * repointed. Runs and old links keep working: the merged row stays until nothing references it
 * (`deleteUnreferencedMergedPeople`), and its slug redirects to the target.
 */
async function mergeUnlinkedPeople(
  tx: Tx,
  claims: readonly Claim[],
  personIds: ReadonlyMap<string, number>,
  now: Date,
): Promise<void> {
  for (const claim of claims) {
    if (claim.isPromoted) continue;
    const target = personIds.get(claim.key);
    if (target === undefined) {
      throw new AppError('INTERNAL', 'identity upgrade target was not written');
    }
    const absorbed = claim.rows.filter((id) => id !== target);
    if (absorbed.length === 0) continue;
    await tx
      .update(personAliases)
      .set({ personId: target })
      .where(inArray(personAliases.personId, absorbed));
    // Rows already merged into an absorbed row now point at the target too: chains stay flat.
    await tx
      .update(people)
      .set({ mergedIntoPersonId: target, updatedAt: now })
      .where(inArray(people.mergedIntoPersonId, absorbed));
    await tx
      .update(people)
      .set({ mergedIntoPersonId: target, updatedAt: now })
      .where(inArray(people.id, absorbed));
  }
}

/**
 * Deletes merged people nothing references any more: no alias, no merged row pointing at them,
 * no run (`run_person_stats` lists every person of a run; `run_pr_credits`,
 * `run_area_person_stats` and `run_areas.top_owner_person_id` are checked as well, so the result does
 * not depend on that being so), no pull request. Old runs keep their
 * merged person until retention deletes them. Returns how many rows were deleted.
 */
export async function deleteUnreferencedMergedPeople(db: Db): Promise<number> {
  const result = await db.execute(sql`
    delete from people p
    where p.merged_into_person_id is not null
      and not exists (select 1 from person_aliases a where a.person_id = p.id)
      and not exists (select 1 from people m where m.merged_into_person_id = p.id)
      and not exists (select 1 from run_person_stats s where s.person_id = p.id)
      and not exists (select 1 from run_pr_credits c where c.person_id = p.id)
      and not exists (select 1 from run_area_person_stats a where a.person_id = p.id)
      and not exists (select 1 from run_areas t where t.top_owner_person_id = p.id)
      and not exists (select 1 from pull_requests r where r.author_person_id = p.id)
  `);
  return result.count;
}

/**
 * Refreshes `people` profiles (login, name, avatar, bot flag) for GitHub accounts seen as PR,
 * review or issue actors, and returns the person id for each GitHub user id. The identity stage
 * only fills profiles for accounts it verifies itself; these actors are confirmed by GitHub.
 */
export async function upsertGithubActors(
  db: Db,
  input: { actors: readonly GithubActor[]; now: Date },
): Promise<Map<number, number>> {
  const byId = new Map(input.actors.map((actor) => [actor.id, actor]));
  if (byId.size === 0) return new Map();
  const drafts = [...byId.values()].map(
    (actor): PersonDraft => ({
      key: `gh:${actor.id}`,
      kind: actor.isBot ? 'bot' : 'user',
      githubUserId: actor.id,
      login: actor.login,
      kindConfirmed: true,
      displayName: displayNameFor({ name: actor.name, login: actor.login, gitNames: [] }),
      displayNameFromGithub: true,
      avatarUrl: actor.avatarUrl,
      unlinkedKey: null,
      absorbsUnlinkedKeys: [],
    }),
  );
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${IDENTITY_LOCK_KEY}::bigint)`);
    const personIds = await upsertPeople(tx, drafts, input.now);
    return new Map([...byId.keys()].map((id) => [id, personIds.get(`gh:${id}`) as number]));
  });
}

// Returns the person id for each draft key. Rows are written in a fixed order (by GitHub user
// id, then unlinked key).
async function upsertPeople(
  tx: Tx,
  drafts: readonly PersonDraft[],
  now: Date,
): Promise<Map<string, number>> {
  const linked = drafts
    .filter((draft) => draft.githubUserId !== null)
    .sort((a, b) => (a.githubUserId as number) - (b.githubUserId as number));
  const unlinked = drafts
    .filter((draft) => draft.githubUserId === null)
    .sort((a, b) => ((a.unlinkedKey as string) < (b.unlinkedKey as string) ? -1 : 1));
  const ids = new Map<string, number>();
  await releaseLogins(tx, linked, now);
  await upsertLinkedPeople(tx, linked, now, ids);
  await upsertUnlinkedPeople(tx, unlinked, now, ids);
  return ids;
}

// A bot stays a bot unless the incoming kind comes from a GitHub actor seen this run: a later
// run served from the cache has no actor and must not downgrade it.
const keepBotUnlessConfirmed = sql`case when ${people.kind} = 'bot' then 'bot'::person_kind else excluded.kind end`;

// Linked people: GitHub-sourced names, logins and avatars are never replaced by weaker data.
// Statements are split by the two flags that change the conflict update.
async function upsertLinkedPeople(
  tx: Tx,
  linked: readonly PersonDraft[],
  now: Date,
  ids: Map<string, number>,
): Promise<void> {
  for (const kindConfirmed of [true, false]) {
    for (const fromGithub of [true, false]) {
      const subset = linked.filter(
        (draft) =>
          draft.kindConfirmed === kindConfirmed && draft.displayNameFromGithub === fromGithub,
      );
      for await (const batch of batched(subset, BATCH_SIZE)) {
        const rows = await upsertLinkedBatch(tx, batch, now, { kindConfirmed, fromGithub });
        const keyById = new Map(batch.map((draft) => [draft.githubUserId, draft.key]));
        for (const row of rows) ids.set(keyById.get(row.githubUserId) as string, row.id);
      }
    }
  }
}

function upsertLinkedBatch(
  tx: Tx,
  batch: readonly PersonDraft[],
  now: Date,
  flags: { kindConfirmed: boolean; fromGithub: boolean },
) {
  return tx
    .insert(people)
    .values(
      batch.map((draft) => ({
        kind: draft.kind,
        githubUserId: draft.githubUserId,
        login: draft.login,
        displayName: draft.displayName,
        avatarUrl: draft.avatarUrl,
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: people.githubUserId,
      set: {
        kind: flags.kindConfirmed ? sql`excluded.kind` : keepBotUnlessConfirmed,
        login: sql`coalesce(excluded.login, ${people.login})`,
        displayName: flags.fromGithub ? sql`excluded.display_name` : people.displayName,
        avatarUrl: sql`coalesce(excluded.avatar_url, ${people.avatarUrl})`,
        updatedAt: sql`excluded.updated_at`,
      },
    })
    .returning({ id: people.id, githubUserId: people.githubUserId });
}

// Unlinked people are shared across repositories: the first writer names the person.
async function upsertUnlinkedPeople(
  tx: Tx,
  unlinked: readonly PersonDraft[],
  now: Date,
  ids: Map<string, number>,
): Promise<void> {
  for await (const batch of batched(unlinked, BATCH_SIZE)) {
    const rows = await tx
      .insert(people)
      .values(
        batch.map((draft) => ({
          kind: draft.kind,
          displayName: draft.displayName,
          unlinkedKey: draft.unlinkedKey,
          updatedAt: now,
        })),
      )
      .onConflictDoUpdate({
        target: people.unlinkedKey,
        // The key is unlinked again (its account went away): a merged row is live again.
        set: {
          kind: keepBotUnlessConfirmed,
          mergedIntoPersonId: null,
          updatedAt: sql`excluded.updated_at`,
        },
      })
      .returning({ id: people.id, unlinkedKey: people.unlinkedKey });
    const keyByUnlinkedKey = new Map(batch.map((draft) => [draft.unlinkedKey, draft.key]));
    for (const row of rows) ids.set(keyByUnlinkedKey.get(row.unlinkedKey) as string, row.id);
  }
}

// Clears `login` on every other person holding a login that a draft now owns, so the unique
// `login_lower` index cannot reject the upsert (DATA_MODEL §3 login reuse).
async function releaseLogins(tx: Tx, linked: readonly PersonDraft[], now: Date): Promise<void> {
  const claims = linked.filter((draft) => draft.login !== null);
  for await (const batch of batched(claims, BATCH_SIZE)) {
    const values = sql.join(
      batch.map(
        (draft) => sql`(${draft.login?.toLowerCase()}::text, ${draft.githubUserId}::bigint)`,
      ),
      sql`, `,
    );
    await tx
      .update(people)
      .set({ login: null, updatedAt: now })
      .where(
        sql`exists (
          select 1 from (values ${values}) as claim(login_lower, user_id)
          where claim.login_lower = ${people.loginLower}
            and ${people.githubUserId} is distinct from claim.user_id
        )`,
      );
  }
}

// The incoming set is the repository's complete alias set, so aliases that are no longer in
// history (rewritten or removed) disappear with the delete.
async function replaceRepoAliases(
  tx: Tx,
  repoId: number,
  drafts: readonly AliasDraft[],
  personIds: ReadonlyMap<string, number>,
): Promise<void> {
  await tx.delete(personAliases).where(eq(personAliases.repoId, repoId));
  for await (const batch of batched(drafts, BATCH_SIZE)) {
    await tx.insert(personAliases).values(
      batch.map((draft) => {
        const personId = personIds.get(draft.personKey);
        if (personId === undefined) {
          throw new AppError('INTERNAL', 'alias refers to a person that was not written');
        }
        return {
          repoId,
          emailHmac: draft.emailHmac,
          personId,
          groupKey: draft.groupKey,
          source: draft.source,
          displayName: draft.displayName,
          commitCount: draft.commitCount,
          sampleCommitSha: draft.sampleCommitSha,
          firstSeenAt: draft.firstSeenAt,
          lastSeenAt: draft.lastSeenAt,
        };
      }),
    );
  }
}

// Cache entries checked at `now`, expiring per `resolutionExpiry`.
async function upsertEmailResolutions(
  tx: Tx,
  drafts: readonly ResolutionDraft[],
  now: Date,
): Promise<void> {
  for await (const batch of batched(drafts, BATCH_SIZE)) {
    await tx
      .insert(emailResolutions)
      .values(
        batch.map((draft) => ({
          emailHmac: draft.emailHmac,
          githubUserId: draft.githubUserId,
          status: draft.status,
          source: draft.source,
          checkedAt: now,
          expiresAt: resolutionExpiry(draft.status, now),
        })),
      )
      .onConflictDoUpdate({
        target: emailResolutions.emailHmac,
        set: {
          githubUserId: sql`excluded.github_user_id`,
          status: sql`excluded.status`,
          source: sql`excluded.source`,
          checkedAt: sql`excluded.checked_at`,
          expiresAt: sql`excluded.expires_at`,
        },
      });
  }
}
