import type { GithubActor, IdentityResolution, PersonDraft, RawAlias } from '@shiplog/core';
import { hmacEmail, parseMailmap, resolveIdentities } from '@shiplog/core';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import { getCachedResolutions, getKnownAliases } from '../src/read';
import { emailResolutions, people, personAliases, repos } from '../src/schema';
import { buildEmailResolution, buildPerson, buildRepo, resetDb, setupTestDb } from '../src/testing';
import {
  NOT_FOUND_TTL_DAYS,
  RESOLVED_TTL_DAYS,
  resolutionExpiry,
  writeIdentityResolution,
} from '../src/write';
import { CHECK_VIOLATION, countRows, pgErrorCode } from './test-db';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const NOW = new Date('2026-06-01T00:00:00.000Z');
const DAY_MS = 86_400_000;
const hmac = (email: string) => hmacEmail('db-identity-test-key-db-identity-test', email);
const sha = (n: number) => n.toString(16).padStart(40, '0');

async function newRepo(): Promise<number> {
  const [repo] = await db.insert(repos).values(buildRepo()).returning();
  if (!repo) throw new Error('repo insert failed');
  return repo.id;
}

function person(o: Partial<PersonDraft> & Pick<PersonDraft, 'key'>): PersonDraft {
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
  person({ key: `gh:${id}`, githubUserId: id, ...o });
const unlinked = (key: string, o: Partial<PersonDraft> = {}) =>
  person({ key: `unlinked:${key}`, kind: 'unlinked', unlinkedKey: key, ...o });

async function write(repoId: number, resolution: Partial<IdentityResolution>, now = NOW) {
  await writeIdentityResolution(db, {
    repoId,
    now,
    resolution: { people: [], aliases: [], resolutions: [], ...resolution },
  });
}

const loginOf = async (githubUserId: number) =>
  (await db.select().from(people).where(eq(people.githubUserId, githubUserId)))[0]?.login;

describe('people', () => {
  test('upserts linked and unlinked people and keeps ids stable on rewrite', async () => {
    const repoId = await newRepo();
    const drafts = [
      linked(10, {
        login: 'ada',
        displayName: 'Ada',
        avatarUrl: 'https://a.test/1',
      }),
      unlinked('key-1', { displayName: 'Bob' }),
    ];
    await write(repoId, { people: drafts });
    const first = await db.select().from(people).orderBy(people.id);
    await write(repoId, { people: drafts });
    const second = await db.select().from(people).orderBy(people.id);

    expect(second.map((p) => p.id)).toEqual(first.map((p) => p.id));
    expect(second).toHaveLength(2);
    expect(second[0]).toMatchObject({
      kind: 'user',
      githubUserId: 10,
      login: 'ada',
      displayName: 'Ada',
      avatarUrl: 'https://a.test/1',
      unlinkedKey: null,
    });
    expect(second[1]).toMatchObject({
      kind: 'unlinked',
      githubUserId: null,
      login: null,
      unlinkedKey: 'key-1',
      displayName: 'Bob',
    });
  });

  test('the same unlinked key from two repositories is one person', async () => {
    const [repoA, repoB] = [await newRepo(), await newRepo()];
    const draft = unlinked(hmac('ada@example.com'), { displayName: 'Ada' });
    const aliasFor = (personKey: string) => ({
      emailHmac: hmac('ada@example.com'),
      personKey,
      groupKey: hmac('ada@example.com'),
      source: 'unresolved' as const,
      displayName: 'Ada',
      commitCount: 1,
      sampleCommitSha: sha(1),
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });
    await write(repoA, { people: [draft], aliases: [aliasFor(draft.key)] });
    await write(repoB, { people: [draft], aliases: [aliasFor(draft.key)] });

    expect(await countRows(db, people)).toBe(1);
    const aliases = await db.select().from(personAliases);
    expect(aliases).toHaveLength(2);
    expect(new Set(aliases.map((a) => a.personId)).size).toBe(1);
  });

  test('a confirmed login is taken over from the previous holder', async () => {
    const repoId = await newRepo();
    await write(repoId, { people: [linked(1, { login: 'Shared' })] });
    await write(repoId, { people: [linked(2, { login: 'shared' })] });

    expect(await loginOf(1)).toBeNull();
    expect(await loginOf(2)).toBe('shared');
  });

  test('logins can be swapped between two accounts in one write', async () => {
    const repoId = await newRepo();
    await write(repoId, {
      people: [linked(1, { login: 'a' }), linked(2, { login: 'b' })],
    });
    await write(repoId, {
      people: [linked(1, { login: 'b' }), linked(2, { login: 'a' })],
    });
    expect(await loginOf(1)).toBe('b');
    expect(await loginOf(2)).toBe('a');
  });

  test('an unlinked holder also loses a login that an account takes over', async () => {
    const [holder] = await db
      .insert(people)
      .values(
        buildPerson({ kind: 'unlinked', githubUserId: null, unlinkedKey: 'k', login: 'taken' }),
      )
      .returning();
    const repoId = await newRepo();
    await write(repoId, { people: [linked(5, { login: 'taken' })] });
    const [after] = await db
      .select()
      .from(people)
      .where(eq(people.id, holder?.id ?? -1));
    expect(after?.login).toBeNull();
    expect(await loginOf(5)).toBe('taken');
  });

  test('a draft without a login keeps the login the person already has', async () => {
    const repoId = await newRepo();
    await write(repoId, { people: [linked(1, { login: 'Ada' })] });
    await write(repoId, { people: [linked(1, { login: null })] });
    expect(await loginOf(1)).toBe('Ada');
  });

  test('weaker data does not downgrade GitHub-sourced name and avatar', async () => {
    const repoId = await newRepo();
    await write(repoId, {
      people: [
        linked(1, {
          login: 'ada',
          displayName: 'Ada Lovelace',
          displayNameFromGithub: true,
          avatarUrl: 'https://a.test/1',
        }),
      ],
    });
    await write(repoId, {
      people: [linked(1, { displayName: 'git ada', displayNameFromGithub: false })],
    });
    const [row] = await db.select().from(people);
    expect(row).toMatchObject({
      displayName: 'Ada Lovelace',
      login: 'ada',
      avatarUrl: 'https://a.test/1',
    });
  });

  test('a shared unlinked person keeps the name given at creation', async () => {
    const [repoA, repoB] = [await newRepo(), await newRepo()];
    await write(repoA, { people: [unlinked('k', { displayName: 'First' })] });
    await write(repoB, { people: [unlinked('k', { displayName: 'Second' })] });
    const [row] = await db.select().from(people);
    expect(row?.displayName).toBe('First');
  });

  test('bot kind sticks unless the incoming kind is confirmed by a GitHub actor', async () => {
    const repoId = await newRepo();
    const kindOf = async () => (await db.select().from(people))[0]?.kind;
    await write(repoId, { people: [linked(5, { kind: 'bot', kindConfirmed: true })] });
    await write(repoId, { people: [linked(5, { kind: 'user', kindConfirmed: false })] });
    expect(await kindOf()).toBe('bot');
    await write(repoId, { people: [linked(5, { kind: 'user', kindConfirmed: true })] });
    expect(await kindOf()).toBe('user');
    await write(repoId, { people: [linked(5, { kind: 'bot', kindConfirmed: false })] });
    expect(await kindOf()).toBe('bot');
  });

  test('an unlinked bot stays a bot when another repository sees a human name', async () => {
    const [repoA, repoB] = [await newRepo(), await newRepo()];
    await write(repoA, { people: [unlinked('k', { kind: 'bot' })] });
    await write(repoB, { people: [unlinked('k', { kind: 'unlinked' })] });
    expect((await db.select().from(people))[0]?.kind).toBe('bot');
  });

  test('the table rejects a person with neither a user id nor an unlinked key', async () => {
    const error = await db
      .insert(people)
      .values(buildPerson({ githubUserId: null, unlinkedKey: null }))
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(pgErrorCode(error)).toBe(CHECK_VIOLATION);
  });
});

describe('aliases', () => {
  test('stores aliases per repository and links them to people', async () => {
    const [repoA, repoB] = [await newRepo(), await newRepo()];
    const draft = linked(7, { login: 'ada' });
    const alias = (email: string, o: { commitCount: number; firstSeenAt: Date }) => ({
      emailHmac: hmac(email),
      personKey: draft.key,
      groupKey: hmac('ada@example.com'),
      source: 'api' as const,
      displayName: 'Ada',
      sampleCommitSha: sha(1),
      lastSeenAt: NOW,
      ...o,
    });
    await write(repoA, {
      people: [draft],
      aliases: [
        alias('a@example.com', { commitCount: 3, firstSeenAt: NOW }),
        alias('gone@example.com', { commitCount: 1, firstSeenAt: NOW }),
      ],
    });
    await write(repoB, {
      people: [draft],
      aliases: [alias('b@example.com', { commitCount: 1, firstSeenAt: NOW })],
    });
    // Rewriting repo A replaces its aliases: counts are overwritten and aliases missing from
    // the new full set are deleted. Repo B is untouched.
    await write(repoA, {
      people: [draft],
      aliases: [alias('a@example.com', { commitCount: 6, firstSeenAt: NOW })],
    });

    const known = await getKnownAliases(db, repoA);
    expect(known).toHaveLength(1);
    expect(known[0]).toMatchObject({
      emailHmac: hmac('a@example.com'),
      commitCount: 6,
      firstSeenAt: NOW,
      source: 'api',
      displayName: 'Ada',
    });
    expect((await getKnownAliases(db, repoB)).map((a) => a.emailHmac)).toEqual([
      hmac('b@example.com'),
    ]);
    const [personRow] = await db.select().from(people);
    expect(known[0]?.personId).toBe(personRow?.id);
  });

  test('an alias pointing at an unwritten person fails and writes nothing', async () => {
    const repoId = await newRepo();
    await expect(
      write(repoId, {
        people: [linked(1)],
        aliases: [
          {
            emailHmac: hmac('a@example.com'),
            personKey: 'gh:999',
            groupKey: 'g',
            source: 'api',
            displayName: 'A',
            commitCount: 1,
            sampleCommitSha: sha(1),
            firstSeenAt: NOW,
            lastSeenAt: NOW,
          },
        ],
      }),
    ).rejects.toThrow('not written');
    expect(await countRows(db, people)).toBe(0);
  });
});

describe('email resolution cache', () => {
  test('resolved entries expire after 180 days and not-found after 30', async () => {
    const repoId = await newRepo();
    await write(repoId, {
      resolutions: [
        { emailHmac: 'r', githubUserId: 5, status: 'resolved', source: 'api' },
        { emailHmac: 'n', githubUserId: null, status: 'not_found', source: 'noreply_legacy' },
      ],
    });
    const rows = await db.select().from(emailResolutions).orderBy(emailResolutions.emailHmac);
    expect(rows.map((r) => [r.emailHmac, r.status, r.githubUserId, r.source])).toEqual([
      ['n', 'not_found', null, 'noreply_legacy'],
      ['r', 'resolved', 5, 'api'],
    ]);
    expect(rows[0]?.expiresAt).toEqual(new Date(NOW.getTime() + NOT_FOUND_TTL_DAYS * DAY_MS));
    expect(rows[1]?.expiresAt).toEqual(new Date(NOW.getTime() + RESOLVED_TTL_DAYS * DAY_MS));
    expect(rows[0]?.checkedAt).toEqual(NOW);
    expect(resolutionExpiry('resolved', NOW)).toEqual(rows[1]?.expiresAt);
  });

  test('re-checking an email replaces its entry and restarts the expiry', async () => {
    const repoId = await newRepo();
    await write(repoId, {
      resolutions: [{ emailHmac: 'e', githubUserId: null, status: 'not_found', source: 'api' }],
    });
    const later = new Date(NOW.getTime() + 40 * DAY_MS);
    await write(
      repoId,
      { resolutions: [{ emailHmac: 'e', githubUserId: 9, status: 'resolved', source: 'api' }] },
      later,
    );
    const [row] = await db.select().from(emailResolutions);
    expect(row).toMatchObject({ githubUserId: 9, status: 'resolved', checkedAt: later });
    expect(row?.expiresAt).toEqual(new Date(later.getTime() + RESOLVED_TTL_DAYS * DAY_MS));
  });

  test('getCachedResolutions returns unexpired entries only', async () => {
    await db.insert(emailResolutions).values([
      buildEmailResolution({
        emailHmac: 'live',
        status: 'resolved',
        githubUserId: 3,
        expiresAt: new Date(NOW.getTime() + DAY_MS),
      }),
      buildEmailResolution({
        emailHmac: 'live-null',
        status: 'not_found',
        expiresAt: new Date(NOW.getTime() + DAY_MS),
      }),
      buildEmailResolution({
        emailHmac: 'forever',
        status: 'resolved',
        githubUserId: 4,
        expiresAt: null,
      }),
      buildEmailResolution({
        emailHmac: 'expired',
        status: 'resolved',
        githubUserId: 5,
        expiresAt: new Date(NOW.getTime() - DAY_MS),
      }),
      buildEmailResolution({
        emailHmac: 'other',
        status: 'resolved',
        githubUserId: 6,
        expiresAt: null,
      }),
    ]);
    const cached = await getCachedResolutions(
      db,
      ['live', 'live-null', 'forever', 'expired', 'unknown'],
      NOW,
    );
    expect(cached).toEqual(
      new Map<string, number | null>([
        ['live', 3],
        ['live-null', null],
        ['forever', 4],
      ]),
    );
    expect(await getCachedResolutions(db, [], NOW)).toEqual(new Map());
  });
});

describe('end to end with identity resolution', () => {
  const T = new Date('2026-02-01T00:00:00Z');
  const alias = (email: string, name: string, n: number, authored = true): RawAlias => ({
    email,
    name,
    names: [{ name, count: n }],
    sampleSha: sha(n),
    authoredSampleSha: authored ? sha(n) : null,
    commitCount: n,
    firstSeenAt: T,
    lastSeenAt: T,
  });
  const actor = (id: number, login: string, o: Partial<GithubActor> = {}): GithubActor => ({
    id,
    login,
    isBot: false,
    name: null,
    avatarUrl: null,
    ...o,
  });

  async function resolve(aliases: RawAlias[], cached = new Map<string, number | null>()) {
    return resolveIdentities(
      { aliases, mailmap: parseMailmap('Ada <ada@example.com> <old@example.com>'), cached, hmac },
      {
        resolveEmails: async (samples) =>
          new Map(
            samples.map((s) => [
              s.groupKey,
              s.sampleSha === sha(3)
                ? actor(30, 'carol', { name: 'Carol C' })
                : s.sampleSha === sha(7)
                  ? actor(70, 'some-app', { isBot: true })
                  : null,
            ]),
          ),
        lookupLogins: async (logins) =>
          new Map(
            logins.map((l) => [
              l,
              l === 'legacy'
                ? actor(40, 'Legacy')
                : l === 'ada'
                  ? actor(1, 'Ada', { name: 'Ada Lovelace', avatarUrl: 'https://a.test/1' })
                  : null,
            ]),
          ),
      },
    );
  }

  test('no text column of people, person_aliases or email_resolutions contains an email', async () => {
    const repoId = await newRepo();
    const aliases = [
      alias('1+Ada@users.noreply.github.com', 'ada@example.com', 1),
      alias('old@example.com', 'Ada <ada@example.com>', 2),
      alias('carol@example.com', 'Carol', 3),
      alias('legacy@users.noreply.github.com', 'Legacy', 4),
      alias('nobody@example.com', 'nobody@example.com', 5),
      alias('49699333+dependabot[bot]@users.noreply.github.com', 'dependabot[bot]', 6),
      alias('dee@example.com', 'Dee <dee@example.com>', 8, false),
      alias('eve@example.com', '<eve@example.com>', 9, false),
    ];
    const resolution = await resolve(aliases);
    await write(repoId, resolution);
    await write(repoId, resolution);

    for (const table of ['people', 'person_aliases', 'email_resolutions']) {
      const rows = await db.execute<{ text: string }>(
        sql`select t::text as text from ${sql.identifier(table)} t`,
      );
      expect(rows.length, table).toBeGreaterThan(0);
      for (const row of rows) expect(row.text, table).not.toContain('@');
    }
    const rows = await db.select({ kind: people.kind }).from(people);
    const counts = Object.fromEntries(
      ['user', 'bot', 'unlinked'].map((kind) => [kind, rows.filter((r) => r.kind === kind).length]),
    );
    expect(counts).toEqual({ user: 3, bot: 1, unlinked: 4 });
    // The verified noreply profile is stored; the co-author-only emails were never looked up.
    const [ada] = await db.select().from(people).where(eq(people.githubUserId, 1));
    expect(ada).toMatchObject({
      login: 'Ada',
      displayName: 'Ada Lovelace',
      avatarUrl: 'https://a.test/1',
    });
    const cached = await getCachedResolutions(
      db,
      [hmac('dee@example.com'), hmac('eve@example.com')],
      NOW,
    );
    expect(cached.size).toBe(0);
  });

  test('cache written by one run is read back and skips lookups in the next', async () => {
    const repoId = await newRepo();
    const aliases = [
      alias('carol@example.com', 'Carol', 3),
      alias('nobody@example.com', 'Nobody', 5),
    ];
    await write(repoId, await resolve(aliases));

    const cached = await getCachedResolutions(
      db,
      aliases.map((a) => hmac(a.email)),
      NOW,
    );
    expect(cached).toEqual(
      new Map<string, number | null>([
        [hmac('carol@example.com'), 30],
        [hmac('nobody@example.com'), null],
      ]),
    );

    let apiCalls = 0;
    const second = await resolveIdentities(
      { aliases, mailmap: parseMailmap(''), cached, hmac },
      {
        resolveEmails: async () => {
          apiCalls += 1;
          return new Map();
        },
        lookupLogins: async () => new Map(),
      },
    );
    expect(apiCalls).toBe(0);
    await write(repoId, second);
    const [carol] = await db.select().from(people).where(eq(people.githubUserId, 30));
    expect(carol).toMatchObject({ login: 'carol', displayName: 'Carol C' });
    expect(await countRows(db, people)).toBe(2);
  });

  test('an API-resolved bot is still a bot on the next run, which is served from the cache', async () => {
    const repoId = await newRepo();
    const aliases = [alias('app@example.com', 'Some App', 7)];
    await write(repoId, await resolve(aliases));
    const kindOf = async () => (await db.select().from(people))[0]?.kind;
    expect(await kindOf()).toBe('bot');

    const cached = await getCachedResolutions(db, [hmac('app@example.com')], NOW);
    expect(cached.get(hmac('app@example.com'))).toBe(70);
    const second = await resolve(aliases, cached);
    expect(second.people[0]).toMatchObject({ kind: 'user', kindConfirmed: false });
    await write(repoId, second);
    expect(await kindOf()).toBe('bot');
    expect((await db.select().from(people))[0]).toMatchObject({ login: 'some-app' });
  });
});

describe('large writes and concurrency', () => {
  const COUNT = 2300;
  const draftsFor = (from: number, to: number) => {
    const linkedPeople = Array.from({ length: to - from }, (_, i) =>
      linked(from + i + 1, { login: `user${from + i + 1}`, displayNameFromGithub: i % 2 === 0 }),
    );
    const unlinkedPeople = Array.from({ length: to - from }, (_, i) => unlinked(`key-${from + i}`));
    return [...linkedPeople, ...unlinkedPeople];
  };

  test('writes more than 1,000 rows of every kind across batch boundaries', async () => {
    const repoId = await newRepo();
    const drafts = draftsFor(0, COUNT);
    await write(repoId, {
      people: drafts,
      aliases: drafts.map((draft, i) => ({
        emailHmac: `hmac-${i}`,
        personKey: draft.key,
        groupKey: 'g',
        source: 'unresolved' as const,
        displayName: 'N',
        commitCount: 1,
        sampleCommitSha: sha(i + 1),
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      })),
      resolutions: Array.from({ length: 2100 }, (_, i) => ({
        emailHmac: `res-${i}`,
        githubUserId: i % 2 === 0 ? i : null,
        status: i % 2 === 0 ? ('resolved' as const) : ('not_found' as const),
        source: 'api' as const,
      })),
    });
    expect(await countRows(db, people)).toBe(COUNT * 2);
    expect(await countRows(db, personAliases)).toBe(COUNT * 2);
    expect(await countRows(db, emailResolutions)).toBe(2100);
    const known = await getKnownAliases(db, repoId);
    expect(new Set(known.map((a) => a.personId)).size).toBe(COUNT * 2);
    const cached = await getCachedResolutions(
      db,
      Array.from({ length: 2100 }, (_, i) => `res-${i}`),
      NOW,
    );
    expect(cached.size).toBe(2100);
  });

  test('concurrent writes with overlapping people in opposite order do not deadlock', async () => {
    const [repoA, repoB] = [await newRepo(), await newRepo()];
    const forward = draftsFor(0, 300);
    const backward = [...forward].reverse();
    await Promise.all([
      write(repoA, { people: forward }),
      write(repoB, { people: backward }),
      write(repoA, { people: forward }),
    ]);
    expect(await countRows(db, people)).toBe(600);
  });
});
