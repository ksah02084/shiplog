import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  type CommandSearchResult,
  normalizeQuery,
  parsePrNumber,
  SEARCH_GROUP_LIMIT,
  SEARCH_MAX_LENGTH,
  searchCommandMenu,
} from '../src/read';
import { getRunInfo } from '../src/read/run-info';
import {
  people,
  pullRequests,
  repoNames,
  repos,
  runAreas,
  runPersonStats,
  runPrs,
  runs,
} from '../src/schema';
import {
  buildPerson,
  buildPullRequest,
  buildRepo,
  buildRepoName,
  buildRun,
  buildRunArea,
  buildRunPersonStats,
  buildRunPr,
  DEMO_CURRENT_RUN_ID,
  DEMO_LEGACY_NAME,
  DEMO_NAME,
  DEMO_OWNER,
  DEMO_REPO_ID,
  resetDb,
  seedDemo,
  setupTestDb,
} from '../src/testing';

// The command menu's search (UI 6) on the demo seed plus a second public repository.

let db: Db;
const SCOPE = { owner: DEMO_OWNER, name: DEMO_NAME };
const OTHER = { owner: 'other', name: 'elsewhere' };
/** The live run of the second (public) repository, set in `beforeAll`. */
let otherRunId = '';

beforeAll(async () => {
  db = await setupTestDb();
  await resetDb(db);
  await seedDemo(db);
  // A second repository with things only it has.
  const [repo] = await db
    .insert(repos)
    .values(
      buildRepo({
        id: 920_001,
        owner: OTHER.owner,
        name: OTHER.name,
        description: 'The other one',
      }),
    )
    .returning();
  const repoId = repo?.id ?? 0;
  await db
    .insert(repoNames)
    .values(buildRepoName({ repoId, ownerLower: OTHER.owner, nameLower: OTHER.name }));
  const [run] = await db
    .insert(runs)
    .values(
      buildRun({
        repoId,
        status: 'ready',
        finishedAt: new Date('2026-02-01T00:00:00Z'),
        githubSyncedAt: new Date('2026-02-01T00:00:00Z'),
      }),
    )
    .returning();
  const runId = run?.id ?? '';
  otherRunId = runId;
  await db.update(repos).set({ currentRunId: runId }).where(eq(repos.id, repoId));
  const [bee, ada] = await db
    .insert(people)
    .values([
      buildPerson({
        kind: 'user',
        login: 'bee-only',
        displayName: 'Bee Elsewhere',
        githubUserId: 920_101,
      }),
      // The same GitHub account as the demo's Ada: one person in two repositories.
      buildPerson({
        kind: 'user',
        login: 'ada-other',
        displayName: 'Ada Lovelace',
        githubUserId: 920_102,
      }),
    ])
    .returning();
  await db
    .insert(runPersonStats)
    .values([
      buildRunPersonStats({ runId, personId: bee?.id ?? 0, isBot: false, prsMerged: 3 }),
      buildRunPersonStats({ runId, personId: ada?.id ?? 0, isBot: false, prsMerged: 9 }),
    ]);
  await db.insert(runAreas).values(buildRunArea({ runId, id: 0, path: '', name: OTHER.name }));
  await db.insert(runAreas).values(
    buildRunArea({
      runId,
      id: 1,
      path: 'only-in-other/xyz',
      depth: 2,
      parentId: 0,
      name: 'xyz',
      isModule: false,
    }),
  );
  await db.insert(pullRequests).values(
    buildPullRequest({
      repoId,
      number: 5,
      title: 'zzz only elsewhere',
      mergedAt: new Date('2026-01-10T00:00:00Z'),
    }),
  );
  await db.insert(runPrs).values(buildRunPr({ runId, prNumber: 5 }));
}, 60_000);
afterAll(async () => {
  try {
    await resetDb(db);
  } finally {
    await closeDb(db);
  }
});

const inRepo = async (q: string, scope = SCOPE) => {
  const result = await searchCommandMenu(db, { scope, q });
  if (result?.scope !== 'repo') throw new Error('expected a repository result');
  return result;
};
const everywhere = async (q: string) => {
  const result = await searchCommandMenu(db, { scope: null, q });
  if (result?.scope !== 'global') throw new Error('expected a global result');
  return result;
};

describe('helpers', () => {
  test('a number names a PR, with or without the hash', () => {
    expect(parsePrNumber('#123')).toBe(123);
    expect(parsePrNumber(' 7 ')).toBe(7);
    expect(parsePrNumber('#0')).toBeNull();
    expect(parsePrNumber('#12a')).toBeNull();
    expect(parsePrNumber('#99999999999')).toBeNull();
  });

  test('queries are trimmed, stripped of NUL and capped', () => {
    expect(normalizeQuery('  ada\u0000  ')).toBe('ada');
    expect(normalizeQuery('x'.repeat(500))).toHaveLength(SEARCH_MAX_LENGTH);
  });
});

describe('inside a repository', () => {
  test('finds people by login or name, exact and prefix matches first, humans before bots', async () => {
    const result = await inRepo('ada');
    expect(result.people.map((person) => person.identity)).toEqual(['ada-l']);
    const byName = await inRepo('lovelace');
    expect(byName.people[0]).toMatchObject({ displayName: 'Ada Lovelace', isBot: false });
    const dependabot = await inRepo('bot');
    expect(dependabot.people.map((person) => [person.identity, person.isBot])).toEqual([
      ['dependabot[bot]', true],
    ]);
    // An unlinked person has no login and is found by name, addressed by `~id`.
    const unlinked = await inRepo('unlinked contrib');
    expect(unlinked.people[0]?.identity).toMatch(/^~\d+$/);
    expect(unlinked.people[0]?.isUnlinked).toBe(true);
    // Exact before substring: `grace-h` named exactly comes before names that merely contain it.
    expect((await inRepo('grace-h')).people[0]?.identity).toBe('grace-h');
  });

  test('finds areas by any part of the path, the closest name first, awkward names included', async () => {
    const web = await inRepo('web');
    expect(web.areas.map((area) => area.path)).toEqual([
      'apps/web',
      'apps/web/src',
      'apps/web/widgets',
    ]);
    expect(web.areas[0]).toMatchObject({ isModule: true });
    expect((await inRepo('日本語')).areas.map((area) => area.path)).toEqual(['docs/日本語-café']);
    expect((await inRepo('release notes')).areas.map((area) => area.path)).toEqual([
      'docs/Release Notes',
    ]);
    expect((await inRepo('c#')).areas.map((area) => area.path)).toContain('docs/c#');
  });

  test('LIKE’s wildcards in the query match only themselves', async () => {
    // Unescaped, `100%` would match `docs/100x` too, and `%%` or `__` everything.
    expect((await inRepo('100%')).areas.map((area) => area.path)).toEqual(['docs/100%']);
    expect((await inRepo('%%')).areas).toEqual([]);
    expect((await inRepo('__')).areas).toEqual([]);
    expect((await inRepo('e_f')).areas.map((area) => area.path)).toEqual(['docs/a b#c%d.e_f']);
    expect((await inRepo('\\\\')).areas).toEqual([]);
    expect((await inRepo("'; drop table people; --")).people).toEqual([]);
  });

  test('#123 and 123 find the PR by number first, then titles that contain the text', async () => {
    const jump = await inRepo('#12');
    expect(jump.prs[0]).toMatchObject({ number: 12, isExact: true });
    expect(jump.people).toEqual([]);
    expect(jump.areas).toEqual([]);
    const plain = await inRepo('12');
    expect(plain.prs[0]).toMatchObject({ number: 12, isExact: true });
    expect(plain.prs.filter((pr) => pr.isExact)).toHaveLength(1);
    expect((await inRepo('#999999')).prs).toEqual([]);
    // The open and the closed PR are found by number too.
    expect((await inRepo('#901')).prs[0]).toMatchObject({ number: 901, state: 'open' });
  });

  test('finds PRs by title, newest first, at most eight', async () => {
    const result = await inRepo('feat');
    expect(result.prs.length).toBe(SEARCH_GROUP_LIMIT);
    expect(result.prs.every((pr) => pr.title.includes('feat'))).toBe(true);
    const merged = await db.execute<{ number: number }>(sql`
      SELECT number::int AS number FROM pull_requests
      WHERE repo_id = ${DEMO_REPO_ID} AND title ILIKE '%feat%' AND state = 'merged' ORDER BY merged_at DESC, number DESC LIMIT 8`);
    expect(result.prs.map((pr) => pr.number)).toEqual(
      merged.map((row) => row.number).filter((number) => number !== 901),
    );
  });

  test('is scoped to the repository: nothing of another repository leaks in, and the reverse', async () => {
    const mine = await inRepo('elsewhere');
    expect(mine).toMatchObject({ people: [], areas: [], prs: [] });
    const theirs = await inRepo('elsewhere', OTHER);
    expect(theirs.people.map((person) => person.identity)).toEqual(['bee-only']);
    expect((await inRepo('only-in-other', OTHER)).areas.map((area) => area.path)).toEqual([
      'only-in-other/xyz',
    ]);
    expect((await inRepo('zzz', OTHER)).prs.map((pr) => pr.number)).toEqual([5]);
    expect((await inRepo('zzz')).prs).toEqual([]);
    expect((await inRepo('#5', OTHER)).prs[0]?.title).toBe('zzz only elsewhere');
  });

  test('a renamed repository answers to its old name and reports the canonical one', async () => {
    const result = await inRepo('ada', { owner: DEMO_OWNER, name: DEMO_LEGACY_NAME });
    expect(result.repo).toEqual({ owner: DEMO_OWNER, name: DEMO_NAME });
    expect(result.people[0]?.identity).toBe('ada-l');
    // Names are case-insensitive.
    expect((await inRepo('ada', { owner: 'DEMO', name: 'Shiplog-Demo' })).people).toHaveLength(1);
  });

  test('an unknown repository, or one without live data, has no results', async () => {
    expect(
      await searchCommandMenu(db, { scope: { owner: 'no', name: 'such' }, q: 'ada' }),
    ).toBeNull();
    const [live] = await db
      .select({ id: repos.currentRunId })
      .from(repos)
      .where(eq(repos.id, 920_001));
    await db.update(repos).set({ currentRunId: null }).where(eq(repos.id, 920_001));
    expect(await searchCommandMenu(db, { scope: OTHER, q: 'bee' })).toBeNull();
    await db
      .update(repos)
      .set({ currentRunId: live?.id ?? null })
      .where(eq(repos.id, 920_001));
  });

  test('too short a query finds nothing, except a PR number', async () => {
    expect(await inRepo('a')).toMatchObject({ people: [], areas: [], prs: [] });
    expect(await inRepo('')).toMatchObject({ people: [], areas: [], prs: [] });
    expect((await inRepo('7')).prs.length).toBeGreaterThan(0);
  });

  test('a PR merged after the run’s sync, or in no run, is not offered', async () => {
    const info = await getRunInfo(db, DEMO_CURRENT_RUN_ID);
    const synced = info?.githubSyncedAt as Date;
    await db.insert(pullRequests).values([
      buildPullRequest({ repoId: DEMO_REPO_ID, number: 9101, title: 'qqq in a newer run' }),
      buildPullRequest({
        repoId: DEMO_REPO_ID,
        number: 9102,
        title: 'qqq too new',
        mergedAt: new Date(synced.getTime() + 3_600_000),
      }),
      buildPullRequest({
        repoId: DEMO_REPO_ID,
        number: 9103,
        title: 'qqq in the run',
        mergedAt: new Date(synced.getTime() - 3_600_000),
      }),
    ]);
    await db
      .insert(runPrs)
      .values([9102, 9103].map((prNumber) => buildRunPr({ runId: DEMO_CURRENT_RUN_ID, prNumber })));
    expect((await inRepo('qqq')).prs.map((pr) => pr.number)).toEqual([9103]);
    expect((await inRepo('#9101')).prs).toEqual([]);
    expect((await inRepo('#9102')).prs).toEqual([]);
  });
});

describe('outside a repository', () => {
  test('finds public repositories by any part of owner/name', async () => {
    const result = await everywhere('shiplog');
    // The private notes repository never shows; the docs repository is the quieter public one.
    expect(result.repos.map((repo) => `${repo.owner}/${repo.name}`)).toEqual([
      'demo/shiplog-demo',
      'demo/shiplog-docs',
    ]);
    expect((await everywhere('demo/shiplog')).repos).toHaveLength(2);
    expect((await everywhere('internal-notes')).repos).toEqual([]);
    expect((await everywhere('SHIPLOG-DEMO')).repos).toHaveLength(1);
    expect((await everywhere('%%')).repos).toEqual([]);
  });

  test('finds people with a GitHub account, each once, by login for their /u/ page', async () => {
    const result = await everywhere('ada');
    // Two accounts named Ada Lovelace; Ada is in three repositories and is listed once.
    expect(result.people.map((person) => person.identity)).toEqual(['ada-l', 'ada-other']);
    // Unlinked identities and bots are not offered across repositories.
    expect((await everywhere('unlinked')).people).toEqual([]);
    expect((await everywhere('dependabot')).people).toEqual([]);
  });

  test('private repositories and the people in them stay out', async () => {
    await db.update(repos).set({ isPrivate: true }).where(eq(repos.id, DEMO_REPO_ID));
    try {
      expect((await everywhere('shiplog')).repos.map((repo) => repo.name)).toEqual([
        'shiplog-docs',
      ]);
      // Grace also works in the public docs repository, so she is still found.
      expect((await everywhere('grace')).people.map((person) => person.identity)).toEqual([
        'grace-h',
      ]);
      // Inside the repository the search still works.
      expect((await inRepo('grace')).people).toHaveLength(1);
    } finally {
      await db.update(repos).set({ isPrivate: false }).where(eq(repos.id, DEMO_REPO_ID));
    }
  });

  test('one letter finds nothing', async () => {
    expect(await everywhere('a')).toEqual({ scope: 'global', repos: [], people: [] });
  });
});

let nextGithubId = 950_000;

/** People with a GitHub account and activity in the run, inserted in order (so later ones have higher ids). */
async function addUsers(
  runId: string,
  logins: string[],
  over: { prsMerged?: number; isBot?: boolean } = {},
) {
  const rows = await db
    .insert(people)
    .values(
      logins.map((login) =>
        buildPerson({
          kind: 'user',
          login,
          displayName: `Name of ${login}`,
          githubUserId: nextGithubId++,
        }),
      ),
    )
    .returning({ id: people.id });
  await db.insert(runPersonStats).values(
    rows.map((row) =>
      buildRunPersonStats({
        runId,
        personId: row.id,
        isBot: over.isBot ?? false,
        prsMerged: over.prsMerged ?? 0,
      }),
    ),
  );
}

describe('people across repositories under load', () => {
  test('an exact login match is never dropped, however many others contain the text', async () => {
    // Eighty busier people whose logins merely contain `zzq`, then the exact one (the highest id).
    await addUsers(
      otherRunId,
      Array.from({ length: 80 }, (_, index) => `zzq-user-${index}`),
      { prsMerged: 50 },
    );
    await addUsers(otherRunId, ['zzq'], { prsMerged: 0 });
    const result = await everywhere('zzq');
    expect(result.people).toHaveLength(8);
    expect(result.people[0]).toMatchObject({ identity: 'zzq' });
    // Prefix matches follow, and none is a stranger.
    expect(result.people.slice(1).every((person) => person.identity.startsWith('zzq-user-'))).toBe(
      true,
    );
  });

  test('prefix matches come before substring matches', async () => {
    await addUsers(otherRunId, ['mid-zzr-x', 'zzr-first'], { prsMerged: 0 });
    const result = await everywhere('zzr');
    expect(result.people.map((person) => person.identity)).toEqual(['zzr-first', 'mid-zzr-x']);
  });

  test('matches that exist only in a private repository or only as bots take no slot', async () => {
    const [priv] = await db
      .insert(repos)
      .values(buildRepo({ id: 920_002, owner: 'secret', name: 'vault', isPrivate: true }))
      .returning();
    await db
      .insert(repoNames)
      .values(buildRepoName({ repoId: priv?.id ?? 0, ownerLower: 'secret', nameLower: 'vault' }));
    const [privRun] = await db
      .insert(runs)
      .values(
        buildRun({
          repoId: priv?.id ?? 0,
          status: 'ready',
          finishedAt: new Date('2026-02-01T00:00:00Z'),
          githubSyncedAt: new Date('2026-02-01T00:00:00Z'),
        }),
      )
      .returning();
    await db
      .update(repos)
      .set({ currentRunId: privRun?.id ?? null })
      .where(eq(repos.id, 920_002));
    // Sixty private-only matches and sixty bot-only matches, then three public ones.
    await addUsers(
      privRun?.id ?? '',
      Array.from({ length: 60 }, (_, index) => `zzp-priv-${index}`),
      { prsMerged: 99 },
    );
    await addUsers(
      otherRunId,
      Array.from({ length: 60 }, (_, index) => `zzp-bot-${index}`),
      { prsMerged: 99, isBot: true },
    );
    await addUsers(otherRunId, ['zzp-pub-1', 'zzp-pub-2', 'zzp-pub-3'], { prsMerged: 1 });
    const result = await everywhere('zzp');
    expect(result.people.map((person) => person.identity).sort()).toEqual([
      'zzp-pub-1',
      'zzp-pub-2',
      'zzp-pub-3',
    ]);
  });
});

describe('the result shape', () => {
  test('is plain data without database types', async () => {
    const result: CommandSearchResult = await inRepo('ada');
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});
