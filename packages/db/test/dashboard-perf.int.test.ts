import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  AREA_PRS_PAGE_SIZE,
  getArea,
  getPersonInRepo,
  getProfile,
  getProofCard,
  getPullRequest,
  getRepoDashboard,
  hasAreaInRun,
  hasPullRequestInRun,
  listRepoPeople,
  PERSON_TAB_LIMIT,
  type PersonTab,
  PR_FILES_LIMIT,
  type ProfileUser,
  resolvePersonInRun,
  resolveProfileUser,
  SEARCH_GROUP_LIMIT,
  searchCommandMenu,
} from '../src/read';
import { readReviewPartners } from '../src/read/person-partners';
import { resolveRange } from '../src/read/range';
import { getRunInfo } from '../src/read/run-info';
import { runPersonStats } from '../src/schema';
import {
  LARGE_HEAVY_PR,
  LARGE_NAME,
  LARGE_OWNER,
  resetDb,
  seedLarge,
  setupTestDb,
} from '../src/testing';

// Performance gate of ROADMAP Tasks 11, 12, 13 and 15: every dashboard, people, person-profile, area, pull request, cross-repository profile and proof card read stays under 150 ms, and the command menu's search under 100 ms, on the
// large dataset (2,000 people, 500 weeks, 20,000 PRs, 40,000 reviews, ~200k weekly rows), warm,
// median of five runs. Query plans are in the PR notes (`EXPLAIN ANALYZE`).

const LIMIT_MS = 150;
const SEARCH_LIMIT_MS = 100;
const RUNS = 5;

let db: Db;
let runId: string;

beforeAll(async () => {
  db = await setupTestDb();
  try {
    await resetDb(db);
    const started = performance.now();
    ({ runId } = await seedLarge(db));
    process.stdout.write(`seedLarge took ${((performance.now() - started) / 1000).toFixed(1)} s\n`);
  } catch (error) {
    // Do not leave the pool (and the seed's connection) open when the seed fails.
    await closeDb(db);
    throw error;
  }
}, 300_000);
afterAll(async () => {
  try {
    // Also stops a seed still running after a hook timeout (resetDb terminates it).
    await resetDb(db);
  } finally {
    await closeDb(db);
  }
});

/** The runs of the latest `medianMs`, for assertion messages. */
let lastRuns: number[] = [];

async function medianMs(read: () => Promise<unknown>): Promise<number> {
  await read(); // warm: plan and buffer caches, driver statement cache
  const times: number[] = [];
  for (let run = 0; run < RUNS; run += 1) {
    const start = performance.now();
    await read();
    times.push(performance.now() - start);
  }
  lastRuns = times;
  return [...times].sort((a, b) => a - b)[Math.floor(RUNS / 2)] ?? Number.POSITIVE_INFINITY;
}

/** `42.1 ms (runs 40/42/43/44/51)`: the median and every run, for a failure message. */
const report = (median: number) =>
  `${median.toFixed(1)} ms (runs ${lastRuns.map((ms) => ms.toFixed(0)).join('/')})`;

const RANGES = ['all', '90d', '12m', '2023-01..2024-06'];

describe('reads on the large dataset', () => {
  test.each(RANGES)('getRepoDashboard (%s) is under 150 ms', async (range) => {
    const ms = await medianMs(() =>
      getRepoDashboard(db, { runId, range, metric: 'prs', sort: 'prs_merged', dir: 'desc' }),
    );
    expect(ms, `${range}: ${report(ms)}`).toBeLessThan(LIMIT_MS);
  });

  test.each(RANGES)('listRepoPeople (%s, sorted by reach) is under 150 ms', async (range) => {
    const ms = await medianMs(() =>
      listRepoPeople(db, { runId, range, sort: 'authors_reviewed', dir: 'desc' }),
    );
    expect(ms, `${range}: ${report(ms)}`).toBeLessThan(LIMIT_MS);
  });

  test('the headline figures agree between all time and a range that covers everything', async () => {
    const base = { runId, metric: 'prs', sort: 'prs_merged', dir: 'desc' } as const;
    const all = await getRepoDashboard(db, { ...base, range: 'all' });
    const covering = await getRepoDashboard(db, { ...base, range: '2016-01..2026-12' });
    expect(covering?.facts).toEqual(all?.facts);
    // Bots are listed apart and counted in neither.
    expect(all?.facts.contributors).toBe(2000);
    expect(all?.bots.total).toBe(20);
  });
});

describe('person profile reads on the large dataset', () => {
  const TABS: PersonTab[] = ['overview', 'prs', 'reviews', 'areas'];
  let heavy: { personId: number; login: string };

  beforeAll(async () => {
    // The non-bot person with the most merged PRs: the heaviest profile.
    const [row] = await db.execute<{ person_id: number; login: string }>(sql`
      SELECT s.person_id::int AS person_id, p.login
      FROM run_person_stats s JOIN people p ON p.id = s.person_id
      WHERE s.run_id = ${runId} AND NOT s.is_bot
      ORDER BY s.prs_merged DESC, s.person_id LIMIT 1`);
    if (!row) throw new Error('no heavy person');
    heavy = { personId: row.person_id, login: row.login };
  });

  test('the heavy person has more PRs and reviews than a tab shows, and the tabs say so', async () => {
    expect(heavy.login).toBe('large-user-1');
    const prs = await getPersonInRepo(db, {
      runId,
      personId: heavy.personId,
      range: 'all',
      tab: 'prs',
    });
    const reviews = await getPersonInRepo(db, {
      runId,
      personId: heavy.personId,
      range: 'all',
      tab: 'reviews',
    });
    if (prs?.tab !== 'prs' || reviews?.tab !== 'reviews') throw new Error('wrong tabs');
    expect(prs.prs.rows).toHaveLength(PERSON_TAB_LIMIT);
    expect(prs.prs.total).toBeGreaterThan(PERSON_TAB_LIMIT);
    expect(prs.prs.total).toBeGreaterThan(prs.prs.rows.length);
    expect(reviews.reviews.rows).toHaveLength(PERSON_TAB_LIMIT);
    expect(reviews.reviews.total).toBeGreaterThan(PERSON_TAB_LIMIT);
  });

  test('readReviewPartners (the works-most-with read) is under 150 ms, every range', async () => {
    const run = await getRunInfo(db, runId);
    const [stats] = await db
      .select()
      .from(runPersonStats)
      .where(and(eq(runPersonStats.runId, runId), eq(runPersonStats.personId, heavy.personId)));
    if (!run || run.repoId === null || !stats) throw new Error('no run');
    for (const range of RANGES) {
      const scope = {
        run: { ...run, repoId: run.repoId },
        personId: heavy.personId,
        weeks: resolveRange(range, run.finishedAt),
        stats,
      };
      const ms = await medianMs(() => readReviewPartners(db, scope));
      expect(ms, `${range}: ${report(ms)}`).toBeLessThan(LIMIT_MS);
    }
    const overview = await getPersonInRepo(db, {
      runId,
      personId: heavy.personId,
      range: 'all',
      tab: 'overview',
    });
    if (overview?.tab !== 'overview') throw new Error('wrong tab');
    expect(overview.overview.collaborators.reviews).toHaveLength(5);
    expect(overview.overview.collaborators.reviewsTotal).toBeGreaterThan(5);
    expect(overview.overview.collaborators.reviewedBy).toHaveLength(5);
  });

  test('resolvePersonInRun (by login) is under 150 ms', async () => {
    const ms = await medianMs(() => resolvePersonInRun(db, { runId, slug: heavy.login }));
    expect(ms, `${report(ms)}`).toBeLessThan(LIMIT_MS);
  });

  for (const range of RANGES) {
    test.each(TABS)(`getPersonInRepo (%s, ${range}) is under 150 ms`, async (tab) => {
      const ms = await medianMs(() =>
        getPersonInRepo(db, { runId, personId: heavy.personId, range, tab, sort: undefined }),
      );
      expect(ms, `${tab}/${range}: ${report(ms)}`).toBeLessThan(LIMIT_MS);
    });
  }

  test('the profile agrees with the people table for the same range', async () => {
    for (const range of ['all', '12m']) {
      const profile = await getPersonInRepo(db, {
        runId,
        personId: heavy.personId,
        range,
        tab: 'overview',
      });
      const listing = await listRepoPeople(db, { runId, range, sort: 'prs_merged', dir: 'desc' });
      const row = listing?.people.find((person) => person.personId === heavy.personId);
      expect(profile?.tab === 'overview' && profile.overview.facts.prsMerged).toBe(row?.prsMerged);
      expect(profile?.tab === 'overview' && profile.overview.facts.reviewsSubstantive).toBe(
        row?.reviewsSubstantive,
      );
    }
  });

  test('the PR list counts the same PRs as the merged PRs figure, and reviews the same as the review figures', async () => {
    const base = { runId, personId: heavy.personId, range: 'all' } as const;
    const overview = await getPersonInRepo(db, { ...base, tab: 'overview' });
    const prs = await getPersonInRepo(db, { ...base, tab: 'prs' });
    const reviews = await getPersonInRepo(db, { ...base, tab: 'reviews' });
    if (overview?.tab !== 'overview' || prs?.tab !== 'prs' || reviews?.tab !== 'reviews') {
      throw new Error('wrong tabs');
    }
    expect(prs.prs.total).toBe(overview.overview.facts.prsMerged);
    expect(reviews.reviews.total).toBe(
      overview.overview.facts.reviewsSubstantive + overview.overview.facts.reviewsApprovalOnly,
    );
  });
});

describe('profile and proof card reads on the large dataset', () => {
  // The busiest person works in the main repository and in three public companion repositories (and
  // a private one the profile must leave out): the profile of someone active in several repositories.
  const COMPANIONS = ['shiplog-large-ext-1', 'shiplog-large-ext-2', 'shiplog-large-ext-3'];
  let heavy: ProfileUser;

  beforeAll(async () => {
    const user = await resolveProfileUser(db, 'large-user-1');
    if (!user) throw new Error('no heavy user');
    heavy = user;
  });

  test('resolveProfileUser (by login and by id) is under 150 ms', async () => {
    const byLogin = await medianMs(() => resolveProfileUser(db, 'large-user-1'));
    expect(byLogin, `${report(byLogin)}`).toBeLessThan(LIMIT_MS);
    const byId = await medianMs(() => resolveProfileUser(db, `~${heavy.personId}`));
    expect(byId, `${report(byId)}`).toBeLessThan(LIMIT_MS);
  });

  test.each(RANGES)('getProfile (%s) over four repositories is under 150 ms', async (range) => {
    const ms = await medianMs(() => getProfile(db, { person: heavy, range }));
    process.stdout.write(`getProfile ${range}: ${report(ms)}\n`);
    expect(ms, `${range}: ${report(ms)}`).toBeLessThan(LIMIT_MS);
  });

  test('the profile lists the main repository and the public companions, never the private one', async () => {
    const profile = await getProfile(db, { person: heavy, range: 'all' });
    const names = profile?.repos.map((repo) => repo.name).sort();
    expect(names).toEqual([LARGE_NAME, ...COMPANIONS].sort());
    expect(profile?.totals.repositories).toBe(4);
    // The totals are the sums of the listed repositories, and the heavy person has more than a PR in each.
    expect(profile?.totals.prsMerged).toBe(
      profile?.repos.reduce((total, repo) => total + repo.prsMerged, 0),
    );
    const main = profile?.repos.find((repo) => repo.name === LARGE_NAME);
    const person = await getPersonInRepo(db, {
      runId,
      personId: heavy.personId,
      range: 'all',
      tab: 'overview',
    });
    expect(main?.prsMerged).toBe(person?.tab === 'overview' && person.overview.facts.prsMerged);
  });

  test('a range sums the same weeks as the person page of each repository', async () => {
    const profile = await getProfile(db, { person: heavy, range: '12m' });
    const person = await getPersonInRepo(db, {
      runId,
      personId: heavy.personId,
      range: '12m',
      tab: 'overview',
    });
    const main = profile?.repos.find((repo) => repo.name === LARGE_NAME);
    expect(main?.prsMerged).toBe(person?.tab === 'overview' && person.overview.facts.prsMerged);
    expect(main?.reviewsSubstantive).toBe(
      person?.tab === 'overview' && person.overview.facts.reviewsSubstantive,
    );
  });

  test('getProofCard (with and without the narrative read) is under 150 ms', async () => {
    for (const withNarrative of [true, false]) {
      const ms = await medianMs(() =>
        getProofCard(db, { runId, personId: heavy.personId, withNarrative }),
      );
      process.stdout.write(`getProofCard narrative ${withNarrative}: ${report(ms)}\n`);
      expect(ms, `narrative ${withNarrative}: ${report(ms)}`).toBeLessThan(LIMIT_MS);
    }
    const card = await getProofCard(db, { runId, personId: heavy.personId });
    expect(card?.facts.prsMerged).toBeGreaterThan(100);
    expect(card?.topAreas.length).toBeGreaterThan(0);
    expect(card?.topAreas.length).toBeLessThanOrEqual(3);
  });
});

describe('area reads on the large dataset', () => {
  const AREAS = [
    // The root: every PR, the whole weekly series, every module.
    ['the root', ''],
    // The `packages` container: a plain directory that every PR's files are under (the heaviest prefix).
    ['the heavy container', 'packages'],
    // A module, and a directory deep inside it.
    ['a deep module', 'packages/module-7'],
    ['a deep directory', 'packages/module-7/src/lib'],
  ] as const;

  for (const [label, path] of AREAS) {
    test.each(RANGES)(`getArea (${label}, %s) is under 150 ms`, async (range) => {
      const ms = await medianMs(() => getArea(db, { runId, path, range, metric: 'prs' }));
      expect(ms, `${path} ${range}: ${report(ms)}`).toBeLessThan(LIMIT_MS);
    });
  }

  test('the PR list of the heavy container pages through every PR, and later pages stay fast', async () => {
    const first = await getArea(db, { runId, path: 'packages', range: 'all', metric: 'prs' });
    // Every PR has a human credit except the bots' own: the container touches all of them.
    expect(first?.prs.total).toBeGreaterThan(15_000);
    expect(first?.prs.rows).toHaveLength(AREA_PRS_PAGE_SIZE);
    const ms = await medianMs(() =>
      getArea(db, { runId, path: 'packages', range: 'all', metric: 'prs', page: 400 }),
    );
    expect(ms, `page 400: ${report(ms)}`).toBeLessThan(LIMIT_MS);
  });

  test('a module’s PR list is its own PRs, and the plain directories inside add up', async () => {
    const module = await getArea(db, {
      runId,
      path: 'packages/module-7',
      range: 'all',
      metric: 'prs',
    });
    expect(module?.prs.total).toBeGreaterThan(300);
    expect(module?.prs.total).toBeLessThan(700);
    const lib = await getArea(db, {
      runId,
      path: 'packages/module-7/src/lib',
      range: 'all',
      metric: 'prs',
    });
    // Every PR of the module touches `src/lib` in this dataset.
    expect(lib?.prs.total).toBeLessThanOrEqual(module?.prs.total ?? 0);
    expect(lib?.ownership.attributedLines).toBeGreaterThan(0);
    const listed =
      (lib?.ownership.owners.reduce((total, owner) => total + owner.survivingLines, 0) ?? 0) +
      (lib?.ownership.otherPeople?.lines ?? 0) +
      (lib?.ownership.bots?.lines ?? 0);
    expect(listed).toBeCloseTo(lib?.ownership.attributedLines ?? -1, 3);
  });

  test('the existence checks of the route guards are under 150 ms', async () => {
    const area = await medianMs(() => hasAreaInRun(db, runId, 'packages/module-7/src/lib'));
    expect(area, `${report(area)}`).toBeLessThan(LIMIT_MS);
    const info = await getRunInfo(db, runId);
    if (!info || info.repoId === null) throw new Error('no run');
    const run = { ...info, repoId: info.repoId };
    const pr = await medianMs(() => hasPullRequestInRun(db, run, LARGE_HEAVY_PR));
    expect(pr, `${report(pr)}`).toBeLessThan(LIMIT_MS);
  });
});

describe('pull request reads on the large dataset', () => {
  test('the heavy PR (1,500 files, about 60 reviews, 40 commits) is under 150 ms', async () => {
    const pr = await getPullRequest(db, { runId, number: LARGE_HEAVY_PR });
    expect(pr?.files.total).toBeGreaterThan(1500);
    expect(pr?.files.rows).toHaveLength(PR_FILES_LIMIT);
    expect(pr?.reviews.total).toBeGreaterThanOrEqual(58);
    expect(pr?.commits.total).toBeGreaterThanOrEqual(40);
    expect(pr?.mergedBy).not.toBeNull();
    const ms = await medianMs(() => getPullRequest(db, { runId, number: LARGE_HEAVY_PR }));
    expect(ms, `${report(ms)}`).toBeLessThan(LIMIT_MS);
  });

  test('an ordinary PR, one with a linked issue and one that does not exist are under 150 ms', async () => {
    for (const number of [12_345, 20, 99_999_999]) {
      const ms = await medianMs(() => getPullRequest(db, { runId, number }));
      expect(ms, `#${number}: ${report(ms)}`).toBeLessThan(LIMIT_MS);
    }
    const withIssue = await getPullRequest(db, { runId, number: 20 });
    expect(withIssue?.issues).toHaveLength(1);
    expect(withIssue?.issues[0]?.counted).toBe(true);
  });
});

describe('command menu search on the large dataset', () => {
  const scope = { owner: LARGE_OWNER, name: LARGE_NAME };
  const QUERIES = [
    'large-user-1', // a login: exact, prefix and substring matches over 2,000 people
    'Large User 12', // a display name
    'module-7', // an area path
    'src/lib', // a path fragment that every module has
    'change number 12', // a PR title over 20,000 PRs
    '#12345', // a PR number
    'xyzzy', // nothing
    'ar', // two letters: the loosest allowed query
  ];

  test.each(QUERIES)('search %j inside the repository is under 100 ms', async (q) => {
    const ms = await medianMs(() => searchCommandMenu(db, { scope, q }));
    expect(ms, `${q}: ${report(ms)}`).toBeLessThan(SEARCH_LIMIT_MS);
  });

  test.each(['large', 'shiplog', 'user-1'])(
    'search %j across repositories is under 100 ms',
    async (q) => {
      const ms = await medianMs(() => searchCommandMenu(db, { scope: null, q }));
      expect(ms, `${q}: ${report(ms)}`).toBeLessThan(SEARCH_LIMIT_MS);
    },
  );

  test('returns the best eight of each group', async () => {
    const result = await searchCommandMenu(db, { scope, q: 'large-user-1' });
    if (result?.scope !== 'repo') throw new Error('expected a repository result');
    expect(result.people).toHaveLength(SEARCH_GROUP_LIMIT);
    // The exact login first.
    expect(result.people[0]?.identity).toBe('large-user-1');
    const prs = await searchCommandMenu(db, { scope, q: 'change number 12' });
    if (prs?.scope !== 'repo') throw new Error('expected a repository result');
    expect(prs.prs).toHaveLength(SEARCH_GROUP_LIMIT);
  });
});

describe('the indexes the area and search reads rely on', () => {
  /** The plan of a statement with sequential scans off: it names the indexes the planner can use. */
  async function plan(statement: ReturnType<typeof sql>): Promise<string> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const rows = await tx.execute<{ 'QUERY PLAN': string }>(sql`EXPLAIN ${statement}`);
      return [...rows].map((row) => row['QUERY PLAN']).join('\n');
    });
  }

  test('a path prefix scans pr_files through the text_pattern_ops index', async () => {
    const text = await plan(sql`
      SELECT DISTINCT f.pr_number FROM pr_files f
      WHERE f.repo_id = 910000002 AND f.path LIKE ${'packages/module-7/src/lib/%'} ESCAPE '\\'`);
    expect(text).toContain('pr_files_repo_id_path_idx');
    expect(text).toMatch(/~>=~/);
  });

  test('substring searches use the trigram indexes', async () => {
    const pattern = '%module-7%';
    // The areas of one run are few (hundreds to a few thousand): the planner reads them through the
    // `(run_id, path)` index and filters, or through the trigram index when that is cheaper.
    expect(
      await plan(
        sql`SELECT path FROM run_areas WHERE run_id = ${runId} AND path ILIKE ${pattern} ESCAPE '\\'`,
      ),
    ).toMatch(/run_areas_(path_trgm_idx|run_id_path_uq|run_id_parent_id_idx)/);
    expect(
      await plan(sql`SELECT id FROM people WHERE login ILIKE ${pattern} ESCAPE '\\'`),
    ).toContain('people_login_trgm_idx');
    expect(
      await plan(sql`SELECT id FROM people WHERE display_name ILIKE ${pattern} ESCAPE '\\'`),
    ).toContain('people_display_name_trgm_idx');
    expect(
      await plan(
        sql`SELECT number FROM pull_requests WHERE title ILIKE ${'%number 12%'} ESCAPE '\\'`,
      ),
    ).toContain('pull_requests_title_trgm_idx');
    expect(
      await plan(
        sql`SELECT id FROM repos WHERE (owner_lower || '/' || name_lower) LIKE ${'%shiplog%'} ESCAPE '\\'`,
      ),
    ).toContain('repos_full_name_trgm_idx');
  });
});
