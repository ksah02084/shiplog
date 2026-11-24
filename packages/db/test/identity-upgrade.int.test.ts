// The unlinked-to-linked identity upgrade (ROADMAP Task 16): a person first stored without a GitHub
// account is later found to have one. The row is promoted in place when nothing else holds the
// account, otherwise merged into the linked person; aliases of every repository follow, merged
// rows are never listed, their slugs lead to the person they became, and a garbage collection
// deletes them once nothing references them.

import type { IdentityResolution, PersonDraft } from '@shiplog/core';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  resolveCanonicalPersonId,
  resolvePersonInRun,
  resolveProfileUser,
  searchCommandMenu,
} from '../src/read';
import {
  people,
  personAliases,
  repos,
  runAreaPersonStats,
  runAreas,
  runPersonStats,
  runs,
} from '../src/schema';
import {
  buildPerson,
  buildPersonAlias,
  buildRepo,
  buildRun,
  buildRunArea,
  buildRunAreaPersonStats,
  buildRunPersonStats,
  resetDb,
  setupTestDb,
} from '../src/testing';
import { deleteUnreferencedMergedPeople, writeIdentityResolution } from '../src/write';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const NOW = new Date('2026-06-01T00:00:00.000Z');

async function newRepo(): Promise<number> {
  const [repo] = await db.insert(repos).values(buildRepo()).returning();
  if (!repo) throw new Error('repo insert failed');
  return repo.id;
}

function draft(o: Partial<PersonDraft> & Pick<PersonDraft, 'key'>): PersonDraft {
  return {
    kind: 'user',
    githubUserId: null,
    login: null,
    kindConfirmed: false,
    displayName: 'Someone',
    displayNameFromGithub: false,
    avatarUrl: null,
    unlinkedKey: null,
    absorbsUnlinkedKeys: [],
    ...o,
  };
}

const linked = (id: number, o: Partial<PersonDraft> = {}) =>
  draft({ key: `gh:${id}`, githubUserId: id, ...o });
const unlinked = (key: string, o: Partial<PersonDraft> = {}) =>
  draft({ key: `unlinked:${key}`, kind: 'unlinked', unlinkedKey: key, ...o });

const sha = (n: number) => n.toString(16).padStart(40, '0');

function alias(
  email: string,
  personKey: string,
  o: Partial<IdentityResolution['aliases'][number]> = {},
) {
  return {
    emailHmac: email,
    personKey,
    groupKey: email,
    source: 'unresolved' as const,
    displayName: 'Someone',
    commitCount: 1,
    sampleCommitSha: sha(1),
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    ...o,
  };
}

async function write(repoId: number, resolution: Partial<IdentityResolution>) {
  await writeIdentityResolution(db, {
    repoId,
    now: NOW,
    resolution: { people: [], aliases: [], resolutions: [], ...resolution },
  });
}

/** Stores `key` as an unlinked person in `repoId`, with one alias `email`. Returns the person id. */
async function storeUnlinked(repoId: number, key: string, email = key): Promise<number> {
  await write(repoId, {
    people: [unlinked(key)],
    aliases: [alias(email, `unlinked:${key}`, { groupKey: key })],
  });
  const [row] = await db.select().from(people).where(eq(people.unlinkedKey, key));
  if (!row) throw new Error('unlinked person was not stored');
  return row.id;
}

const aliasPeople = async (repoId: number) =>
  Object.fromEntries(
    (await db.select().from(personAliases).where(eq(personAliases.repoId, repoId))).map((a) => [
      a.emailHmac,
      a.personId,
    ]),
  );

describe('promote', () => {
  test('keeps the id when no row has the account and exactly one unlinked row matches', async () => {
    const r1 = await newRepo();
    const r2 = await newRepo();
    const id = await storeUnlinked(r1, 'key-zed', 'zed@one');
    await write(r2, {
      people: [unlinked('key-zed')],
      aliases: [alias('zed@two', 'unlinked:key-zed', { groupKey: 'key-zed' })],
    });

    await write(r1, {
      people: [
        linked(7, {
          login: 'zed',
          displayName: 'Zed',
          absorbsUnlinkedKeys: ['key-zed', 'zed@one'],
        }),
      ],
      aliases: [alias('zed@one', 'gh:7', { groupKey: 'key-zed', source: 'api' })],
    });

    const rows = await db.select().from(people);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id,
      githubUserId: 7,
      kind: 'user',
      login: 'zed',
      unlinkedKey: null,
      mergedIntoPersonId: null,
    });
    // The other repository's alias already pointed to this very row.
    expect(await aliasPeople(r2)).toEqual({ 'zed@two': id });
    expect(await aliasPeople(r1)).toEqual({ 'zed@one': id });
  });

  test('a bot account promotes to a bot', async () => {
    const repoId = await newRepo();
    await storeUnlinked(repoId, 'key-bot');
    await write(repoId, {
      people: [linked(41, { kind: 'bot', login: 'ci[bot]', absorbsUnlinkedKeys: ['key-bot'] })],
      aliases: [alias('key-bot', 'gh:41')],
    });
    expect((await db.select().from(people))[0]).toMatchObject({ githubUserId: 41, kind: 'bot' });
  });

  test('is idempotent', async () => {
    const repoId = await newRepo();
    await storeUnlinked(repoId, 'key-a');
    const resolution = {
      people: [linked(7, { login: 'a', absorbsUnlinkedKeys: ['key-a'] })],
      aliases: [alias('key-a', 'gh:7')],
    };
    await write(repoId, resolution);
    const first = await db.select().from(people);
    await write(repoId, resolution);
    expect(await db.select().from(people)).toEqual(first);
  });
});

describe('merge', () => {
  test('repoints aliases of every repository and marks the absorbed row', async () => {
    const r1 = await newRepo();
    const r2 = await newRepo();
    const r3 = await newRepo();
    // The account is already known (a pull request actor created it), so nothing is promoted.
    const [account] = await db
      .insert(people)
      .values(buildPerson({ githubUserId: 7, login: 'zed', displayName: 'Zed' }))
      .returning();
    const unlinkedId = await storeUnlinked(r1, 'key-zed', 'zed@one');
    await write(r2, {
      people: [unlinked('key-zed')],
      aliases: [alias('zed@two', 'unlinked:key-zed', { groupKey: 'key-zed' })],
    });
    await write(r3, {
      people: [unlinked('key-other')],
      aliases: [alias('other@three', 'unlinked:key-other')],
    });

    await write(r1, {
      people: [linked(7, { login: 'zed', absorbsUnlinkedKeys: ['key-zed'] })],
      aliases: [alias('zed@one', 'gh:7', { groupKey: 'key-zed' })],
    });

    const target = account?.id as number;
    const merged = await db.select().from(people).where(eq(people.id, unlinkedId));
    expect(merged[0]).toMatchObject({ mergedIntoPersonId: target, githubUserId: null });
    expect(await aliasPeople(r1)).toEqual({ 'zed@one': target });
    // Repository 2 was not part of the run; its alias follows the merge anyway.
    expect(await aliasPeople(r2)).toEqual({ 'zed@two': target });
    // An unrelated unlinked person is untouched.
    const [other] = await db.select().from(people).where(eq(people.unlinkedKey, 'key-other'));
    expect(other?.mergedIntoPersonId).toBeNull();
    expect(await aliasPeople(r3)).toEqual({ 'other@three': other?.id });
  });

  test('two unlinked rows for one account are merged into a new linked person, never promoted', async () => {
    const r1 = await newRepo();
    const r2 = await newRepo();
    const a = await storeUnlinked(r1, 'key-home', 'home@x');
    const b = await storeUnlinked(r2, 'key-work', 'work@x');
    await write(r1, {
      people: [linked(9, { login: 'zed', absorbsUnlinkedKeys: ['key-home', 'key-work'] })],
      aliases: [alias('home@x', 'gh:9')],
    });
    const [account] = await db.select().from(people).where(eq(people.githubUserId, 9));
    expect(account?.id).not.toBe(a);
    expect(account?.id).not.toBe(b);
    const rows = await db
      .select()
      .from(people)
      .where(inArray(people.id, [a, b]));
    expect(rows.map((r) => r.mergedIntoPersonId)).toEqual([account?.id, account?.id]);
    expect(await aliasPeople(r2)).toEqual({ 'work@x': account?.id });
  });

  test('a key named by two accounts goes to the smaller GitHub id', async () => {
    const repoId = await newRepo();
    const id = await storeUnlinked(repoId, 'key-shared');
    await write(repoId, {
      people: [
        linked(20, { login: 'b', absorbsUnlinkedKeys: ['key-shared'] }),
        linked(10, { login: 'a', absorbsUnlinkedKeys: ['key-shared'] }),
      ],
      aliases: [alias('key-shared', 'gh:10')],
    });
    // Account 10 claims the row first and, holding no row yet, takes it over in place.
    expect((await db.select().from(people).where(eq(people.id, id)))[0]).toMatchObject({
      githubUserId: 10,
    });
    expect(await db.select().from(people).where(eq(people.githubUserId, 20))).toHaveLength(1);
  });

  test('is idempotent and survives concurrent runs of two repositories', async () => {
    const r1 = await newRepo();
    const r2 = await newRepo();
    await db.insert(people).values(buildPerson({ githubUserId: 7, login: 'zed' }));
    const unlinkedId = await storeUnlinked(r1, 'key-zed');
    const resolution = {
      people: [linked(7, { login: 'zed', absorbsUnlinkedKeys: ['key-zed'] })],
      aliases: [alias('key-zed', 'gh:7')],
    };
    await Promise.all([write(r1, resolution), write(r2, resolution)]);
    const [account] = await db.select().from(people).where(eq(people.githubUserId, 7));
    const merged = (await db.select().from(people).where(eq(people.id, unlinkedId)))[0];
    expect(merged?.mergedIntoPersonId).toBe(account?.id);
    expect(await aliasPeople(r1)).toEqual({ 'key-zed': account?.id });
    expect(await aliasPeople(r2)).toEqual({ 'key-zed': account?.id });

    const before = await db.select().from(people).orderBy(people.id);
    await write(r1, resolution);
    expect(await db.select().from(people).orderBy(people.id)).toEqual(before);
  });

  test('an unlinked key that shows up again revives a merged row', async () => {
    const repoId = await newRepo();
    await db.insert(people).values(buildPerson({ githubUserId: 7, login: 'zed' }));
    const unlinkedId = await storeUnlinked(repoId, 'key-zed');
    await write(repoId, {
      people: [linked(7, { login: 'zed', absorbsUnlinkedKeys: ['key-zed'] })],
      aliases: [alias('key-zed', 'gh:7')],
    });
    expect(
      (await db.select().from(people).where(eq(people.id, unlinkedId)))[0]?.mergedIntoPersonId,
    ).not.toBeNull();

    // The account went away: the address is unlinked again.
    await write(repoId, {
      people: [unlinked('key-zed')],
      aliases: [alias('key-zed', 'unlinked:key-zed')],
    });
    const revived = (await db.select().from(people).where(eq(people.id, unlinkedId)))[0];
    expect(revived?.mergedIntoPersonId).toBeNull();
    expect(await aliasPeople(repoId)).toEqual({ 'key-zed': unlinkedId });
  });
});

let chainCounter = 0;

describe('canonical person', () => {
  async function chain(length: number): Promise<number[]> {
    const ids: number[] = [];
    for (let i = 0; i < length; i++) {
      const [row] = await db
        .insert(people)
        .values(
          buildPerson({
            kind: 'unlinked',
            githubUserId: null,
            login: null,
            unlinkedKey: `chain-${chainCounter++}-${i}`,
          }),
        )
        .returning();
      ids.push(row?.id as number);
    }
    for (let i = 0; i + 1 < ids.length; i++) {
      await db
        .update(people)
        .set({ mergedIntoPersonId: ids[i + 1] as number })
        .where(eq(people.id, ids[i] as number));
    }
    return ids;
  }

  test('an id that was never merged stands for itself; unknown ids for nobody', async () => {
    const [id] = await chain(1);
    expect(await resolveCanonicalPersonId(db, id as number)).toBe(id);
    expect(await resolveCanonicalPersonId(db, 999_999)).toBeNull();
  });

  test('follows a chain to its end', async () => {
    const ids = await chain(4);
    expect(await resolveCanonicalPersonId(db, ids[0] as number)).toBe(ids[3]);
  });

  test('a loop, or a chain longer than sixteen links, resolves to nobody', async () => {
    const [a, b] = await chain(2);
    await db
      .update(people)
      .set({ mergedIntoPersonId: a as number })
      .where(eq(people.id, b as number));
    expect(await resolveCanonicalPersonId(db, a as number)).toBeNull();

    const long = await chain(20);
    expect(await resolveCanonicalPersonId(db, long[0] as number)).toBeNull();
    expect(await resolveCanonicalPersonId(db, long[10] as number)).toBe(long[19]);
  });

  test('a person cannot be merged into itself', async () => {
    const [id] = await chain(1);
    await expect(
      db
        .update(people)
        .set({ mergedIntoPersonId: id as number })
        .where(eq(people.id, id as number)),
    ).rejects.toThrow();
  });
});

describe('garbage collection', () => {
  async function merged(): Promise<{ target: number; gone: number }> {
    const [target] = await db
      .insert(people)
      .values(buildPerson({ githubUserId: 7, login: 'zed' }))
      .returning();
    const [gone] = await db
      .insert(people)
      .values(
        buildPerson({
          kind: 'unlinked',
          githubUserId: null,
          login: null,
          unlinkedKey: 'k',
          mergedIntoPersonId: target?.id,
        }),
      )
      .returning();
    return { target: target?.id as number, gone: gone?.id as number };
  }

  const alive = async (id: number) =>
    (await db.select().from(people).where(eq(people.id, id))).length === 1;

  test('deletes a merged person nothing references, and never a person that was not merged', async () => {
    const { target, gone } = await merged();
    expect(await deleteUnreferencedMergedPeople(db)).toBe(1);
    expect(await alive(gone)).toBe(false);
    expect(await alive(target)).toBe(true);
    expect(await deleteUnreferencedMergedPeople(db)).toBe(0);
  });

  test('keeps a merged person an alias still points to', async () => {
    const { gone } = await merged();
    const repoId = await newRepo();
    await db.insert(personAliases).values(buildPersonAlias({ repoId, personId: gone }));
    expect(await deleteUnreferencedMergedPeople(db)).toBe(0);
    expect(await alive(gone)).toBe(true);
  });

  test('keeps a merged person an old run still lists, until that run is deleted', async () => {
    const { gone } = await merged();
    const repoId = await newRepo();
    const [run] = await db
      .insert(runs)
      .values(buildRun({ repoId, status: 'ready', finishedAt: NOW }))
      .returning();
    await db
      .insert(runPersonStats)
      .values(buildRunPersonStats({ runId: run?.id as string, personId: gone }));
    expect(await deleteUnreferencedMergedPeople(db)).toBe(0);
    await db.delete(runs).where(eq(runs.id, run?.id as string));
    expect(await deleteUnreferencedMergedPeople(db)).toBe(1);
  });

  test('keeps a merged person that only an area row of a retained run refers to', async () => {
    const { gone } = await merged();
    const repoId = await newRepo();
    const [run] = await db
      .insert(runs)
      .values(buildRun({ repoId, status: 'ready', finishedAt: NOW }))
      .returning();
    const runId = run?.id as string;
    // No `run_person_stats` row: only the other per-run tables mention the person.
    await db.insert(runAreas).values(buildRunArea({ runId, topOwnerPersonId: gone }));
    expect(await deleteUnreferencedMergedPeople(db)).toBe(0);
    await db.delete(runAreas).where(eq(runAreas.runId, runId));

    await db.insert(runAreas).values(buildRunArea({ runId }));
    await db.insert(runAreaPersonStats).values(buildRunAreaPersonStats({ runId, personId: gone }));
    expect(await deleteUnreferencedMergedPeople(db)).toBe(0);
    expect(await alive(gone)).toBe(true);

    await db.delete(runs).where(eq(runs.id, runId));
    expect(await deleteUnreferencedMergedPeople(db)).toBe(1);
  });

  test('keeps a merged person another merged person points to, then removes both leaf first', async () => {
    const { gone } = await merged();
    const [deeper] = await db
      .insert(people)
      .values(
        buildPerson({
          kind: 'unlinked',
          githubUserId: null,
          login: null,
          unlinkedKey: 'k2',
          mergedIntoPersonId: gone,
        }),
      )
      .returning();
    // `deeper` is unreferenced; `gone` is referenced by it.
    expect(await deleteUnreferencedMergedPeople(db)).toBe(1);
    expect(await alive(deeper?.id as number)).toBe(false);
    expect(await alive(gone)).toBe(true);
    expect(await deleteUnreferencedMergedPeople(db)).toBe(1);
    expect(await alive(gone)).toBe(false);
  });
});

describe('reads', () => {
  async function seed() {
    const repoId = await newRepo();
    const [target] = await db
      .insert(people)
      .values(buildPerson({ githubUserId: 7, login: 'zed', displayName: 'Zed Linked' }))
      .returning();
    const [old] = await db
      .insert(people)
      .values(
        buildPerson({
          kind: 'unlinked',
          githubUserId: null,
          login: null,
          unlinkedKey: 'k',
          displayName: 'Zed Unlinked',
          mergedIntoPersonId: target?.id,
        }),
      )
      .returning();
    const [run] = await db
      .insert(runs)
      .values(buildRun({ repoId, status: 'ready', finishedAt: NOW }))
      .returning();
    await db
      .update(repos)
      .set({ currentRunId: run?.id as string })
      .where(eq(repos.id, repoId));
    return { runId: run?.id as string, target: target?.id as number, old: old?.id as number };
  }

  test('the slug of a merged person names the person they became when that person is in the run', async () => {
    const { runId, target, old } = await seed();
    await db.insert(runPersonStats).values(buildRunPersonStats({ runId, personId: target }));
    const person = await resolvePersonInRun(db, { runId, slug: `~${old}` });
    expect(person).toMatchObject({ personId: target, identity: 'zed' });
  });

  test('a run that was computed before the merge still lists the merged person', async () => {
    const { runId, old } = await seed();
    await db.insert(runPersonStats).values(buildRunPersonStats({ runId, personId: old }));
    const person = await resolvePersonInRun(db, { runId, slug: `~${old}` });
    expect(person).toMatchObject({ personId: old, identity: `~${old}` });
  });

  test('a merged person is no /u/ profile of their own and leads to the person they became', async () => {
    const { runId, target, old } = await seed();
    await db.insert(runPersonStats).values(buildRunPersonStats({ runId, personId: target }));
    expect(await resolveProfileUser(db, `~${old}`)).toMatchObject({
      personId: target,
      identity: 'zed',
    });
    // Even a merged row that kept a login and kind never resolves as itself.
    await db.update(people).set({ kind: 'user', login: 'zed-old' }).where(eq(people.id, old));
    await db.insert(runPersonStats).values(buildRunPersonStats({ runId, personId: old }));
    expect(await resolveProfileUser(db, 'zed-old')).toBeNull();
  });

  test('global search never offers a merged person', async () => {
    const { runId, target, old } = await seed();
    await db
      .update(people)
      .set({ kind: 'user', login: 'zed-old', displayName: 'Zed Old' })
      .where(eq(people.id, old));
    await db
      .insert(runPersonStats)
      .values([
        buildRunPersonStats({ runId, personId: target }),
        buildRunPersonStats({ runId, personId: old }),
      ]);
    const result = await searchCommandMenu(db, { scope: null, q: 'zed' });
    expect(result?.scope).toBe('global');
    const logins = result?.scope === 'global' ? result.people.map((p) => p.identity) : [];
    expect(logins).toEqual(['zed']);
  });
});

test('the identity check still demands an account or an unlinked key', async () => {
  await expect(db.insert(people).values({ kind: 'user', displayName: 'Nobody' })).rejects.toThrow();
  expect(await db.execute(sql`select 1 from people`)).toHaveLength(0);
});
