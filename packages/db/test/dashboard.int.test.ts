import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  getPersonSlots,
  getRepoDashboard,
  getRunInfo,
  listRepoPeople,
  resolveRepo,
} from '../src/read';
import {
  people,
  prReviews,
  prSummaries,
  pullRequests,
  repoNames,
  repos,
  runAreas,
  runFeatureClusters,
  runPersonStats,
  runPersonWeekly,
  runPrCredits,
  runPrs,
  runRepoStats,
  runRepoWeekly,
  runs,
} from '../src/schema';
import {
  buildPerson,
  buildPrReview,
  buildPrSummary,
  buildPullRequest,
  buildRepo,
  buildRepoName,
  buildRun,
  buildRunArea,
  buildRunFeatureCluster,
  buildRunPersonStats,
  buildRunPersonWeekly,
  buildRunPr,
  buildRunPrCredit,
  buildRunRepoStats,
  resetDb,
  setupTestDb,
} from '../src/testing';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(async () => {
  await resetDb(db);
});
afterAll(async () => {
  await closeDb(db);
});

const REPO_ID = 5001;
// A Wednesday: relative ranges anchor to its ISO week (Monday 2026-03-02).
const FINISHED_AT = new Date('2026-03-04T12:00:00Z');

interface Fixture {
  runId: string;
  ada: number;
  bo: number;
  cy: number;
  robo: number;
}

/**
 * A small repository whose numbers can be checked by hand. Weekly rows (commits / lines added /
 * lines deleted / merged PRs):
 *
 *   week        ada            bo            cy          robo (bot)
 *   2025-11-24  5 / 50 / 0 / 1
 *   2025-12-01  2 / 20 / 5 / 1 3 / 30 / 3 / 0
 *   2026-01-05  4 / 40 / 10 / 2              1 / 10 / 0 / 1   9 / 90 / 0 / 0
 *   2026-03-02                 6 / 60 / 6 / 2
 *
 * `90d` from 2026-03-04 starts in the week of 2025-12-04, that is 2025-12-01, so the 2025-11-24
 * row is outside it.
 */
async function seedFixture(): Promise<Fixture> {
  await db.insert(repos).values(buildRepo({ id: REPO_ID, owner: 'Acme', name: 'Widgets' }));
  await db
    .insert(repoNames)
    .values(buildRepoName({ repoId: REPO_ID, ownerLower: 'acme', nameLower: 'widgets' }));
  const [run] = await db
    .insert(runs)
    .values(
      buildRun({
        repoId: REPO_ID,
        requestedOwner: 'Acme',
        requestedName: 'Widgets',
        requestedKey: 'acme/widgets',
        status: 'ready',
        headSha: 'a'.repeat(40),
        ownershipMethod: 'sampled',
        ownershipCoverage: 0.5,
        llmProvider: 'test',
        llmFastModel: 'fast',
        llmSmartModel: 'smart',
        warnings: [{ code: 'ownership_sampled', message: 'sampled' }],
        githubSyncedAt: FINISHED_AT,
        finishedAt: FINISHED_AT,
      }),
    )
    .returning({ id: runs.id });
  if (!run) throw new Error('run not inserted');
  const runId = run.id;
  await db.update(repos).set({ currentRunId: runId });

  const [ada, bo, cy, robo] = await db
    .insert(people)
    .values([
      buildPerson({ login: 'ada', displayName: 'Ada' }),
      buildPerson({ login: 'bo', displayName: 'Bo' }),
      buildPerson({
        kind: 'unlinked',
        githubUserId: null,
        login: null,
        displayName: 'Cy',
        unlinkedKey: 'cy-key',
      }),
      buildPerson({ kind: 'bot', login: 'robo[bot]', displayName: 'robo' }),
    ])
    .returning({ id: people.id });
  if (!ada || !bo || !cy || !robo) throw new Error('people not inserted');
  const ids = { ada: ada.id, bo: bo.id, cy: cy.id, robo: robo.id };

  const stats = (personId: number, over: Partial<typeof runPersonStats.$inferInsert>) =>
    buildRunPersonStats({
      runId,
      personId,
      survivingShare: 0.2,
      lastContributionAt: new Date('2026-03-03T00:00:00Z'),
      ...over,
    });
  await db.insert(runPersonStats).values([
    stats(ids.ada, {
      commits: 11,
      linesAddedEffective: 110,
      linesDeletedEffective: 15,
      prsMerged: 4,
      reviewsSubstantive: 1,
      activeWeeks: 3,
      survivalRate: 0.5,
      survivingShare: 0.6,
      authorsReviewed: 1,
    }),
    stats(ids.bo, {
      commits: 9,
      linesAddedEffective: 90,
      linesDeletedEffective: 9,
      prsMerged: 2,
      reviewsSubstantive: 3,
      activeWeeks: 2,
      survivingShare: 0.3,
      authorsReviewed: 1,
    }),
    stats(ids.cy, {
      commits: 1,
      linesAddedEffective: 10,
      linesDeletedEffective: 0,
      prsMerged: 1,
      activeWeeks: 1,
      survivingShare: 0.1,
    }),
    stats(ids.robo, {
      isBot: true,
      commits: 9,
      linesAddedEffective: 90,
      linesDeletedEffective: 0,
      prsMerged: 0,
      activeWeeks: 1,
    }),
  ]);

  const week = (personId: number, weekStart: string, over: object) =>
    buildRunPersonWeekly({
      runId,
      personId,
      week: weekStart,
      commits: 0,
      prsMerged: 0,
      ...over,
    });
  await db.insert(runPersonWeekly).values([
    week(ids.ada, '2025-11-24', {
      commits: 5,
      linesAddedEffective: 50,
      prsMerged: 1,
      survivingLines: 10,
      linesAddedOwnership: 50,
    }),
    week(ids.ada, '2025-12-01', {
      commits: 2,
      linesAddedEffective: 20,
      linesDeletedEffective: 5,
      prsMerged: 1,
      survivingLines: 30,
      linesAddedOwnership: 100,
    }),
    week(ids.bo, '2025-12-01', {
      commits: 3,
      linesAddedEffective: 30,
      linesDeletedEffective: 3,
      reviewsSubstantive: 2,
    }),
    week(ids.ada, '2026-01-05', {
      commits: 4,
      linesAddedEffective: 40,
      linesDeletedEffective: 10,
      prsMerged: 2,
      survivingLines: 30,
      linesAddedOwnership: 60,
    }),
    week(ids.cy, '2026-01-05', { commits: 1, linesAddedEffective: 10, prsMerged: 1 }),
    week(ids.robo, '2026-01-05', { commits: 9, linesAddedEffective: 90 }),
    week(ids.bo, '2026-03-02', {
      commits: 6,
      linesAddedEffective: 60,
      linesDeletedEffective: 6,
      prsMerged: 2,
      reviewsSubstantive: 1,
    }),
  ]);

  // The repository-level series: non-bot only, PRs and commits distinct (see the table above).
  const repoWeek = (week: string, over: Partial<typeof runRepoWeekly.$inferInsert>) => ({
    runId,
    week,
    commits: 0,
    prsMerged: 0,
    linesAddedEffective: 0,
    linesDeletedEffective: 0,
    contributors: 0,
    ...over,
  });
  await db.insert(runRepoWeekly).values([
    repoWeek('2025-11-24', { commits: 5, prsMerged: 1, linesAddedEffective: 50, contributors: 1 }),
    repoWeek('2025-12-01', {
      commits: 5,
      prsMerged: 1,
      linesAddedEffective: 50,
      linesDeletedEffective: 8,
      contributors: 2,
    }),
    // PR 4 is credited to ada and cy but is one PR; the bot's commits and lines are not here.
    repoWeek('2026-01-05', {
      commits: 5,
      prsMerged: 2,
      linesAddedEffective: 50,
      linesDeletedEffective: 10,
      contributors: 2,
    }),
    repoWeek('2026-03-02', {
      commits: 6,
      prsMerged: 2,
      linesAddedEffective: 60,
      linesDeletedEffective: 6,
      contributors: 1,
    }),
  ]);
  await db.insert(runRepoStats).values(
    buildRunRepoStats({
      runId,
      contributors: 3,
      botsExcluded: 1,
      unlinkedPeople: 1,
      commits: 21,
      linesAddedEffective: 300,
      linesDeletedEffective: 24,
      prsMerged: 6,
      modulesCount: 3,
      modulesAtRisk: 2,
      firstCommitAt: new Date('2025-11-26T10:00:00Z'),
    }),
  );
  return { runId, ...ids };
}

/** PRs 1-5 and 7 are human, 6 is bot-only; PR 4 is co-credited to cy. */
async function seedPrs({ runId, ada, bo, cy, robo }: Fixture) {
  const pr = (number: number, mergedAt: string, title: string) =>
    buildPullRequest({
      repoId: REPO_ID,
      number,
      ghId: 9_000_000 + number,
      nodeId: `PR_${number}`,
      title,
      state: 'merged',
      createdAt: new Date('2025-11-01T00:00:00Z'),
      updatedAtGh: new Date(mergedAt),
      mergedAt: new Date(mergedAt),
    });
  await db.insert(pullRequests).values([
    pr(1, '2025-11-26T10:00:00Z', 'feat: one'),
    pr(2, '2025-12-03T10:00:00Z', 'fix: two'),
    pr(3, '2026-01-07T10:00:00Z', 'feat: three'),
    pr(4, '2026-01-08T10:00:00Z', 'feat: four'),
    pr(5, '2026-03-03T10:00:00Z', 'docs: five'),
    pr(6, '2026-01-09T10:00:00Z', 'chore: bump deps'),
    pr(7, '2026-03-03T11:00:00Z', 'fix: seven'),
    // Ingested by a newer run that has not finished: not part of this run.
    pr(8, '2026-03-05T10:00:00Z', 'feat: eight'),
  ]);
  await db
    .insert(runPrs)
    .values(
      [1, 2, 3, 4, 5, 6, 7].map((n) =>
        buildRunPr({ runId, prNumber: n, kind: n % 2 === 0 ? 'fix' : 'feat' }),
      ),
    );
  await db
    .insert(runPrCredits)
    .values([
      buildRunPrCredit({ runId, prNumber: 1, personId: ada }),
      buildRunPrCredit({ runId, prNumber: 2, personId: ada }),
      buildRunPrCredit({ runId, prNumber: 3, personId: ada }),
      buildRunPrCredit({ runId, prNumber: 4, personId: cy, role: 'coauthor' }),
      buildRunPrCredit({ runId, prNumber: 4, personId: ada }),
      buildRunPrCredit({ runId, prNumber: 5, personId: bo }),
      buildRunPrCredit({ runId, prNumber: 6, personId: robo }),
      buildRunPrCredit({ runId, prNumber: 7, personId: bo }),
    ]);
}

const base = { range: 'all', metric: 'prs', sort: 'prs_merged', dir: 'desc' } as const;

describe('getRepoDashboard, all time', () => {
  test('facts are the sums of the non-bot run_repo_weekly series and people are run_person_stats rows', async () => {
    const fixture = await seedFixture();
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId });
    expect(dashboard?.facts).toEqual({
      contributors: 3,
      prsMerged: 6,
      commits: 21,
      // The stored run_repo_stats total (300) includes the bot's 90 lines; the series does not.
      linesAdded: 210,
      linesDeleted: 24,
      modulesAtRisk: 2,
      modulesCount: 3,
    });
    expect(dashboard?.range).toBeNull();
    // Bots are filtered out of the table and listed apart; the unlinked person is included.
    expect(dashboard?.people.total).toBe(3);
    expect(dashboard?.people.rows.map((row) => [row.identity, row.commits, row.prsMerged])).toEqual(
      [
        ['ada', 11, 4],
        ['bo', 9, 2],
        [`~${fixture.cy}`, 1, 1],
      ],
    );
    expect(dashboard?.people.rows[2]).toMatchObject({ isUnlinked: true, displayName: 'Cy' });
    expect(dashboard?.bots.rows.map((row) => row.displayName)).toEqual(['robo']);
  });

  test('exposes run details for the as-of line and the drawer', async () => {
    const fixture = await seedFixture();
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId });
    expect(dashboard?.run).toMatchObject({
      id: fixture.runId,
      status: 'ready',
      headSha: 'a'.repeat(40),
      ownershipMethod: 'sampled',
      ownershipCoverage: 0.5,
      llm: { provider: 'test', fastModel: 'fast', smartModel: 'smart' },
    });
    expect(dashboard?.run.finishedAt.toISOString()).toBe(FINISHED_AT.toISOString());
    expect(dashboard?.run.warnings).toEqual([{ code: 'ownership_sampled', message: 'sampled' }]);
    expect(dashboard?.run.stages).toHaveLength(7);
  });

  test('weekly series cover every week from the first activity to the run week, bots excluded', async () => {
    const fixture = await seedFixture();
    const dashboard = await getRepoDashboard(db, {
      ...base,
      runId: fixture.runId,
      metric: 'commits',
    });
    // 2025-11-24 .. 2026-03-02 is 15 weeks.
    expect(dashboard?.weeks).toHaveLength(15);
    expect(dashboard?.weeks[0]).toBe('2025-11-24');
    expect(dashboard?.weeks.at(-1)).toBe('2026-03-02');
    const byName = Object.fromEntries(
      (dashboard?.activity.series ?? []).map((series) => [series.name, series]),
    );
    expect(byName.Ada?.slot).toBe(1);
    expect(byName.Ada?.values.filter((value) => value > 0)).toEqual([5, 2, 4]);
    expect(byName.Bo?.values.filter((value) => value > 0)).toEqual([3, 6]);
    expect(byName.Robo).toBeUndefined();
    // 11 + 9 + 1 commits, no bot commits.
    const total = (dashboard?.activity.series ?? []).reduce(
      (sum, series) => sum + series.values.reduce((a, b) => a + b, 0),
      0,
    );
    expect(total).toBe(21);
  });

  test('an unknown range falls back to all time', async () => {
    const fixture = await seedFixture();
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId, range: 'bogus' });
    expect(dashboard?.range).toBeNull();
    expect(dashboard?.facts.commits).toBe(21);
  });
});

describe('getRepoDashboard, with a range', () => {
  test('90d equals the weekly sums of the snapped window', async () => {
    const fixture = await seedFixture();
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId, range: '90d' });
    expect(dashboard?.range).toEqual({
      param: '90d',
      fromWeek: '2025-12-01',
      toWeek: '2026-03-02',
    });
    expect(dashboard?.facts).toEqual({
      contributors: 3,
      prsMerged: 5, // PR 2, 3, 4, 5, 7: PR 4 is credited to two people but is one PR
      commits: 16, // 5 + 5 + 6; the 2025-11-24 week and the bot's commits are outside
      linesAdded: 160,
      linesDeleted: 24,
      modulesAtRisk: 2, // a HEAD snapshot, not range-filtered
      modulesCount: 3,
    });
    expect(dashboard?.weeks).toHaveLength(14);
    // Sparklines stop before the week the run finished (2026-03-02), which is incomplete.
    expect(dashboard?.sparklines.commits).toHaveLength(13);
    expect(dashboard?.sparklines.commits.reduce((a, b) => a + b, 0)).toBe(10);
    expect(dashboard?.sparklines.contributors.filter((value) => value > 0)).toEqual([2, 2]);
  });

  test('people show range figures, active weeks and survival of code written in range', async () => {
    const fixture = await seedFixture();
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId, range: '90d' });
    const ada = dashboard?.people.rows.find((row) => row.identity === 'ada');
    expect(ada).toMatchObject({
      commits: 6,
      linesAdded: 60,
      prsMerged: 3,
      activeWeeks: 2,
      survivingLines: 60,
      // (30 + 30) surviving of (100 + 60) written in range.
      survivalRate: 0.375,
      // Snapshots and all-time context are untouched by the range.
      survivingShare: 0.6,
    });
    expect(ada?.lastActiveAt.toISOString()).toBe('2026-03-03T00:00:00.000Z');
  });

  test('people without activity in the range are left out', async () => {
    const fixture = await seedFixture();
    // 2026-01..2026-01 snaps to the weeks 2026-01-05 .. 2026-01-26: only ada and cy are active.
    const dashboard = await getRepoDashboard(db, {
      ...base,
      runId: fixture.runId,
      range: '2026-01..2026-01',
    });
    expect(dashboard?.people.rows.map((row) => row.displayName)).toEqual(['Ada', 'Cy']);
    expect(dashboard?.people.total).toBe(2);
    expect(dashboard?.facts).toMatchObject({ contributors: 2, commits: 5, prsMerged: 2 });
    expect(dashboard?.weeks).toEqual(['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26']);
  });

  test('a range that covers all history gives the same figures as all time', async () => {
    const fixture = await seedFixture();
    const all = await getRepoDashboard(db, { ...base, runId: fixture.runId });
    const covering = await getRepoDashboard(db, {
      ...base,
      runId: fixture.runId,
      range: '2025-11..2026-03',
    });
    expect(covering?.facts).toEqual(all?.facts);
  });

  test('a range with no activity yields zeros and an empty chart', async () => {
    const fixture = await seedFixture();
    const dashboard = await getRepoDashboard(db, {
      ...base,
      runId: fixture.runId,
      range: '2030-01..2030-02',
    });
    expect(dashboard?.facts).toMatchObject({ contributors: 0, commits: 0, prsMerged: 0 });
    expect(dashboard?.weeks).toEqual([]);
    expect(dashboard?.people.rows).toEqual([]);
    expect(dashboard?.activity.series).toEqual([]);
  });
});

describe('person colour slots', () => {
  test('rank by all-time merged PRs, then commits, then id, and ignore the range', async () => {
    const fixture = await seedFixture();
    // Give cy the same PR count as bo: the tie goes to the one with more commits (bo).
    await db
      .update(runPersonStats)
      .set({ prsMerged: 2 })
      .where(eqPerson(fixture.cy, fixture.runId));
    const slots = await getPersonSlots(db, fixture.runId);
    expect(slots.map((slot) => [slot.displayName, slot.slot])).toEqual([
      ['Ada', 1],
      ['Bo', 2],
      ['Cy', 3],
    ]);
    for (const range of ['all', '90d', '2026-01..2026-01']) {
      const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId, range });
      expect(dashboard?.slots).toEqual(slots);
    }
  });

  test('beyond seven people the rest are one Others series', async () => {
    const fixture = await seedFixture();
    const extra = await db
      .insert(people)
      .values(Array.from({ length: 5 }, (_, i) => buildPerson({ displayName: `Extra ${i + 1}` })))
      .returning({ id: people.id });
    await db.insert(runPersonStats).values(
      extra.map((person, i) =>
        buildRunPersonStats({
          runId: fixture.runId,
          personId: person.id,
          prsMerged: 0,
          commits: 5 - i,
        }),
      ),
    );
    await db.insert(runPersonWeekly).values(
      extra.map((person) =>
        buildRunPersonWeekly({
          runId: fixture.runId,
          personId: person.id,
          week: '2026-03-02',
          commits: 1,
        }),
      ),
    );
    const dashboard = await getRepoDashboard(db, {
      ...base,
      runId: fixture.runId,
      metric: 'commits',
    });
    expect(dashboard?.slots).toHaveLength(7);
    const others = dashboard?.activity.series.find((series) => series.personId === null);
    // Ada, Bo, Cy and Extra 1-4 own slots; Extra 5 is the only one in Others.
    expect(others).toMatchObject({ name: 'Others', slot: null });
    expect(others?.values.at(-1)).toBe(1);
    expect(dashboard?.activity.series.filter((series) => series.slot !== null)).toHaveLength(7);
  });
});

describe('sorting', () => {
  test('sorts by an allowlisted column in both directions, with stable ties', async () => {
    const fixture = await seedFixture();
    const names = async (sort: 'commits' | 'name' | 'share' | 'last_active', dir: 'asc' | 'desc') =>
      (await getRepoDashboard(db, { ...base, runId: fixture.runId, sort, dir }))?.people.rows.map(
        (row) => row.displayName,
      );
    expect(await names('commits', 'asc')).toEqual(['Cy', 'Bo', 'Ada']);
    expect(await names('name', 'asc')).toEqual(['Ada', 'Bo', 'Cy']);
    expect(await names('name', 'desc')).toEqual(['Cy', 'Bo', 'Ada']);
    expect(await names('share', 'desc')).toEqual(['Ada', 'Bo', 'Cy']);
    // All three were last active on the same day: ties fall back to commits, then person id.
    expect(await names('last_active', 'desc')).toEqual(['Ada', 'Bo', 'Cy']);
  });
});

describe('default sort', () => {
  test('is merged PRs, or commits for a repository without PRs, and names start A-Z', async () => {
    const fixture = await seedFixture();
    const dashboard = await getRepoDashboard(db, {
      runId: fixture.runId,
      range: 'all',
      metric: 'prs',
    });
    expect(dashboard?.sort).toEqual({ key: 'prs_merged', dir: 'desc' });

    await db.update(runRepoStats).set({ prsMerged: 0 });
    const noPrs = await getRepoDashboard(db, { runId: fixture.runId, range: 'all', metric: 'prs' });
    expect(noPrs?.sort).toEqual({ key: 'commits', dir: 'desc' });

    const byName = await getRepoDashboard(db, {
      runId: fixture.runId,
      range: 'all',
      metric: 'prs',
      sort: 'name',
    });
    expect(byName?.sort).toEqual({ key: 'name', dir: 'asc' });
    expect(byName?.people.rows.map((row) => row.displayName)).toEqual(['Ada', 'Bo', 'Cy']);
  });
});

describe('modules and clusters', () => {
  test('modules carry size, top owner, bus factor and risk; the root module has no owner figures', async () => {
    const fixture = await seedFixture();
    await db.insert(runAreas).values([
      buildRunArea({
        runId: fixture.runId,
        id: 0,
        path: '',
        name: 'Widgets',
        moduleOwnershipLines: 0,
      }),
      buildRunArea({
        runId: fixture.runId,
        id: 1,
        path: 'apps/web',
        parentId: 0,
        depth: 2,
        name: 'web',
        moduleKind: 'manifest',
        moduleOwnershipLines: 1200,
        busFactor: 1,
        topOwnerPersonId: fixture.ada,
        topOwnerShare: 0.7,
        topOwnerLastActiveAt: new Date('2026-03-01T00:00:00Z'),
        risk: 'single_owner',
        ownershipCoverage: 0.5,
      }),
      buildRunArea({
        runId: fixture.runId,
        id: 2,
        path: 'apps',
        parentId: 0,
        depth: 1,
        name: 'apps',
        isModule: false,
        moduleKind: null,
      }),
    ]);
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId });
    expect(dashboard?.modules).toHaveLength(2);
    expect(dashboard?.modules[0]).toMatchObject({
      path: 'apps/web',
      name: 'web',
      ownershipLines: 1200,
      busFactor: 1,
      risk: 'single_owner',
      coverage: 0.5,
      topOwner: { identity: 'ada', displayName: 'Ada' },
    });
    expect(dashboard?.modules[1]).toMatchObject({
      path: '',
      name: '(root)',
      isRoot: true,
      topOwner: null,
    });
  });

  test('repo-level clusters list their top non-bot contributors', async () => {
    const fixture = await seedFixture();
    await seedPrs(fixture);
    await db.insert(runAreas).values(
      buildRunArea({
        runId: fixture.runId,
        id: 3,
        path: 'apps/web',
        name: 'web',
        parentId: 0,
        depth: 2,
      }),
    );
    await db.insert(runFeatureClusters).values([
      buildRunFeatureCluster({
        runId: fixture.runId,
        id: 1,
        personId: null,
        areaId: 3,
        name: 'Feature set',
        prNumbers: [1, 3, 4, 6],
        lastMergedAt: new Date('2026-01-09T00:00:00Z'),
      }),
      // A person-level cluster is not shown on the repository dashboard.
      buildRunFeatureCluster({ runId: fixture.runId, id: 2, personId: fixture.ada, areaId: 3 }),
    ]);
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId });
    expect(dashboard?.clusters).toHaveLength(1);
    expect(dashboard?.clusters[0]).toMatchObject({
      name: 'Feature set',
      areaPath: 'apps/web',
      prCount: 4,
    });
    // PRs 1, 3, 4 are credited to ada (3), PR 4 also to cy (1); PR 6 is bot-only.
    expect(
      dashboard?.clusters[0]?.contributors.map((person) => [person.displayName, person.prs]),
    ).toEqual([
      ['Ada', 3],
      ['Cy', 1],
    ]);
  });
});

describe('recent merged PRs', () => {
  test('lists the run’s newest human PRs with authors and summaries, skipping other runs', async () => {
    const fixture = await seedFixture();
    await seedPrs(fixture);
    await db
      .insert(prSummaries)
      .values(
        buildPrSummary({ repoId: REPO_ID, prNumber: 7, output: { one_line: 'Fixes seven.' } }),
      );
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId });
    // PR 8 belongs to a newer run, PR 6 is credited only to a bot.
    expect(dashboard?.recentPrs.map((pr) => pr.number)).toEqual([7, 5, 4, 3, 2, 1]);
    expect(dashboard?.recentPrs[0]).toMatchObject({
      title: 'fix: seven',
      summary: 'Fixes seven.',
      authors: [{ displayName: 'Bo', identity: 'bo' }],
    });
    expect(dashboard?.recentPrs[1]?.summary).toBeNull();
    // The author comes before the co-author.
    expect(
      dashboard?.recentPrs.find((pr) => pr.number === 4)?.authors.map((a) => a.displayName),
    ).toEqual(['Ada', 'Cy']);
  });

  test('shows only summaries of the current prompt version', async () => {
    const fixture = await seedFixture();
    await seedPrs(fixture);
    await db.insert(prSummaries).values(
      buildPrSummary({
        repoId: REPO_ID,
        prNumber: 7,
        promptVersion: 'pr-summary@0',
        output: { one_line: 'Old wording.' },
      }),
    );
    const dashboard = await getRepoDashboard(db, { ...base, runId: fixture.runId });
    expect(dashboard?.recentPrs[0]?.summary).toBeNull();
  });

  test('follows the range', async () => {
    const fixture = await seedFixture();
    await seedPrs(fixture);
    const dashboard = await getRepoDashboard(db, {
      ...base,
      runId: fixture.runId,
      range: '2026-01..2026-01',
    });
    expect(dashboard?.recentPrs.map((pr) => pr.number)).toEqual([4, 3]);
  });
});

describe('listRepoPeople', () => {
  async function seedReviews({ runId, ada, bo, cy }: Fixture) {
    await seedPrs({ runId, ada, bo, cy, robo: 0 });
    const review = (prNumber: number, reviewer: number, at: string, isSubstantive = true) =>
      buildPrReview({
        repoId: REPO_ID,
        prNumber,
        reviewerPersonId: reviewer,
        submittedAt: new Date(at),
        isSubstantive,
      });
    await db.update(pullRequests).set({ authorPersonId: ada });
    await db
      .update(pullRequests)
      .set({ authorPersonId: bo })
      .where(eqNumber([5, 7]));
    await db
      .insert(prReviews)
      .values([
        review(2, bo, '2025-12-04T10:00:00Z'),
        review(3, bo, '2026-01-08T10:00:00Z'),
        review(4, bo, '2026-01-09T10:00:00Z'),
        review(5, ada, '2026-03-03T10:00:00Z'),
        review(7, cy, '2026-03-03T10:00:00Z', false),
      ]);
  }

  test('all time uses the stored reach, in a range it counts distinct authors reviewed', async () => {
    const fixture = await seedFixture();
    await seedReviews(fixture);
    const all = await listRepoPeople(db, {
      runId: fixture.runId,
      range: 'all',
      sort: 'authors_reviewed',
      dir: 'desc',
    });
    expect(all?.people.map((row) => [row.displayName, row.authorsReviewed])).toEqual([
      ['Ada', 1],
      ['Bo', 1],
      ['Cy', 0],
    ]);
    const january = await listRepoPeople(db, {
      runId: fixture.runId,
      range: '2026-01..2026-01',
      sort: 'authors_reviewed',
      dir: 'desc',
    });
    // bo reviewed ada's PRs 3 and 4 in January, but has no weekly row then and is not listed.
    expect(january?.people.map((row) => [row.displayName, row.authorsReviewed])).toEqual([
      ['Ada', 0],
      ['Cy', 0],
    ]);
    const december = await listRepoPeople(db, {
      runId: fixture.runId,
      range: '2025-12..2026-03',
      sort: 'authors_reviewed',
      dir: 'desc',
    });
    expect(december?.people.map((row) => [row.displayName, row.authorsReviewed])).toEqual([
      ['Ada', 1],
      ['Bo', 1],
      ['Cy', 0],
    ]);
    expect(all?.bots.map((row) => row.displayName)).toEqual(['robo']);
  });

  test('returns null for a run that is unknown or not finished', async () => {
    const fixture = await seedFixture();
    await db.update(runs).set({ status: 'running', finishedAt: null });
    expect(await getRunInfo(db, fixture.runId)).toBeNull();
    expect(
      await listRepoPeople(db, {
        runId: fixture.runId,
        range: 'all',
        sort: 'commits',
        dir: 'desc',
      }),
    ).toBeNull();
    expect(await getRepoDashboard(db, { ...base, runId: fixture.runId })).toBeNull();
  });
});

describe('run scoping', () => {
  test('reviews and PRs written after the live run synced are not counted', async () => {
    const fixture = await seedFixture();
    await seedPrs(fixture);
    await db.update(pullRequests).set({ authorPersonId: fixture.ada });
    await db
      .update(pullRequests)
      .set({ authorPersonId: fixture.bo })
      .where(inArray(pullRequests.number, [5, 7]));
    const review = (prNumber: number, reviewer: number, at: string) =>
      buildPrReview({
        repoId: REPO_ID,
        prNumber,
        reviewerPersonId: reviewer,
        submittedAt: new Date(at),
        isSubstantive: true,
      });
    await db.insert(prReviews).values([
      review(5, fixture.ada, '2026-03-03T10:00:00Z'), // before the sync (2026-03-04T12:00): counts
      review(7, fixture.cy, '2026-03-06T10:00:00Z'), // after the sync: ingested by a newer run
    ]);
    // A PR whose merge was recorded after the sync, with credits written for it by mistake.
    await db.insert(pullRequests).values(
      buildPullRequest({
        repoId: REPO_ID,
        number: 10,
        ghId: 9_000_010,
        nodeId: 'PR_10',
        title: 'feat: late',
        state: 'merged',
        authorPersonId: fixture.ada,
        updatedAtGh: new Date('2026-03-06T10:00:00Z'),
        mergedAt: new Date('2026-03-06T10:00:00Z'),
      }),
    );
    await db.insert(runPrs).values(buildRunPr({ runId: fixture.runId, prNumber: 10 }));
    await db
      .insert(runPrCredits)
      .values(buildRunPrCredit({ runId: fixture.runId, prNumber: 10, personId: fixture.ada }));

    const dashboard = await getRepoDashboard(db, {
      ...base,
      runId: fixture.runId,
      range: '2026-03..2026-03',
    });
    expect(dashboard?.recentPrs.map((pr) => pr.number)).toEqual([7, 5]);

    const people = await listRepoPeople(db, {
      runId: fixture.runId,
      range: '2026-01..2026-03',
      sort: 'authors_reviewed',
      dir: 'desc',
    });
    // ada reviewed bo's PR 5 in time; cy's review of bo's PR 7 came after the sync and is ignored.
    expect(
      Object.fromEntries(
        (people?.people ?? []).map((row) => [row.displayName, row.authorsReviewed]),
      ),
    ).toMatchObject({ Ada: 1, Cy: 0 });
  });
});

describe('resolveRepo', () => {
  test('finds a repository by any name it has carried and reports its live run', async () => {
    const fixture = await seedFixture();
    await db
      .insert(repoNames)
      .values(buildRepoName({ repoId: REPO_ID, ownerLower: 'acme', nameLower: 'gadgets' }));
    for (const name of ['Widgets', 'widgets', 'GADGETS']) {
      const repo = await resolveRepo(db, { owner: 'ACME', name });
      expect(repo).toMatchObject({ id: REPO_ID, owner: 'Acme', name: 'Widgets' });
      expect(repo?.liveRunId).toBe(fixture.runId);
    }
    expect(await resolveRepo(db, { owner: 'acme', name: 'other' })).toBeNull();
  });
});

// Small predicates so the tests read like the rows they select.
function eqPerson(personId: number, runId: string) {
  return and(eq(runPersonStats.personId, personId), eq(runPersonStats.runId, runId));
}
function eqNumber(numbers: number[]) {
  return inArray(pullRequests.number, numbers);
}
