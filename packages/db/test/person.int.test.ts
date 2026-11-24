import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  getPersonInRepo,
  PERSON_AREAS_SORTS,
  PERSON_PRS_SORTS,
  PERSON_REVIEWS_SORTS,
  type PersonInRepo,
  type PersonOverview,
  parsePersonSlug,
  resolvePersonInRun,
} from '../src/read';
import {
  issues,
  people,
  prIssueLinks,
  prReviews,
  prSummaries,
  pullRequests,
  repoNames,
  repos,
  runAreaPersonStats,
  runAreaPersonWeekly,
  runAreas,
  runFeatureClusters,
  runPersonNarratives,
  runPersonStats,
  runPersonWeekly,
  runPrCredits,
  runPrs,
  runs,
} from '../src/schema';
import {
  buildIssue,
  buildPerson,
  buildPrIssueLink,
  buildPrReview,
  buildPrSummary,
  buildPullRequest,
  buildRepo,
  buildRepoName,
  buildRun,
  buildRunArea,
  buildRunAreaPersonStats,
  buildRunAreaPersonWeekly,
  buildRunFeatureCluster,
  buildRunPersonNarrative,
  buildRunPersonStats,
  buildRunPersonWeekly,
  buildRunPr,
  buildRunPrCredit,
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

const REPO_ID = 6001;
// A Wednesday: `90d` anchors to its ISO week (Monday 2026-03-02) and starts in the week of
// 2025-12-01. The sync started at the same instant, so anything dated later is another run's.
const FINISHED_AT = new Date('2026-03-04T12:00:00Z');
const AFTER_SYNC = new Date('2026-03-10T00:00:00Z');

interface Fixture {
  runId: string;
  otherRunId: string;
  ada: number;
  bo: number;
  cy: number;
  robo: number;
  dee: number;
  zed: number;
}

/**
 * One repository whose profile numbers can be checked by hand. Ada's weekly rows:
 *
 *   week        commits  lines +/-  merged PRs (kind)   surviving / written   reviews (sub/appr)  issues
 *   2025-11-24    5      50 / 0     1 (feat) PR 1        10 / 50
 *   2025-12-01    2      20 / 5     1 (fix) PR 2         30 / 100                                   1 (3.5)
 *   2026-01-05    4      40 / 10    2 (feat) PR 3, PR 4  30 / 60
 *   2026-03-02    0       0 / 0     0                                         1 / 1
 *
 * All time: 11 commits, 110 lines added, 4 merged PRs (3 feat, 1 fix), 4 active weeks. `90d` starts
 * at 2025-12-01: 6 commits, 3 PRs, 1 issue, 3 active weeks, survival 60 / 160.
 *
 * Reviews of Ada: PR 5 (Bo's) with a trivial comment and a substantive one, then one more after
 * the sync; PR 7 (Bo's) approved; PR 1 is her own and PR 8 is not in the run. Modules:
 * apps/web (400 lines, bus factor 1, Ada), libs/core (300, bus factor 2, Bo), tools/old (250,
 * bus factor 1, Ada, orphaned), tiny/mod (100, bus factor 1, Ada: too small to count).
 */
async function seedFixture(): Promise<Fixture> {
  await db.insert(repos).values(buildRepo({ id: REPO_ID, owner: 'Acme', name: 'Gadgets' }));
  await db
    .insert(repoNames)
    .values(buildRepoName({ repoId: REPO_ID, ownerLower: 'acme', nameLower: 'gadgets' }));
  const runRow = (over: Partial<typeof runs.$inferInsert>) =>
    buildRun({
      repoId: REPO_ID,
      requestedOwner: 'Acme',
      requestedName: 'Gadgets',
      requestedKey: 'acme/gadgets',
      status: 'ready',
      headSha: 'a'.repeat(40),
      ownershipMethod: 'full',
      ownershipCoverage: 1,
      githubSyncedAt: FINISHED_AT,
      finishedAt: FINISHED_AT,
      ...over,
    });
  const [run] = await db.insert(runs).values(runRow({})).returning({ id: runs.id });
  const [older] = await db
    .insert(runs)
    .values(
      runRow({
        status: 'ready',
        finishedAt: new Date('2026-02-01T12:00:00Z'),
        githubSyncedAt: new Date('2026-02-01T12:00:00Z'),
      }),
    )
    .returning({ id: runs.id });
  if (!run || !older) throw new Error('runs not inserted');
  const runId = run.id;
  await db.update(repos).set({ currentRunId: runId });

  const [ada, bo, cy, robo, dee, zed] = await db
    .insert(people)
    .values([
      buildPerson({ login: 'Ada-L', displayName: 'Ada Lovelace' }),
      buildPerson({ login: 'bo', displayName: 'Bo' }),
      buildPerson({
        kind: 'unlinked',
        githubUserId: null,
        login: null,
        displayName: 'Cy',
        unlinkedKey: 'cy-key',
      }),
      buildPerson({ kind: 'bot', login: 'robo[bot]', displayName: 'robo' }),
      // Someone else took over this person's login, so the person is addressed by id.
      buildPerson({ login: null, displayName: 'Dee' }),
      // Only in the older run.
      buildPerson({ login: 'zed', displayName: 'Zed' }),
    ])
    .returning({ id: people.id });
  if (!ada || !bo || !cy || !robo || !dee || !zed) throw new Error('people not inserted');
  const ids = { ada: ada.id, bo: bo.id, cy: cy.id, robo: robo.id, dee: dee.id, zed: zed.id };

  const stats = (
    runIdOf: string,
    personId: number,
    over: Partial<typeof runPersonStats.$inferInsert>,
  ) =>
    buildRunPersonStats({
      runId: runIdOf,
      personId,
      survivingShare: 0.1,
      firstContributionAt: new Date('2025-11-24T00:00:00Z'),
      lastContributionAt: new Date('2026-03-03T00:00:00Z'),
      ...over,
    });
  await db.insert(runPersonStats).values([
    stats(runId, ids.ada, {
      commits: 11,
      linesAddedEffective: 110,
      linesDeletedEffective: 15,
      linesAddedOwnership: 210,
      survivingLines: 70,
      survivalRate: 1 / 3,
      survivingShare: 0.6,
      churnRate: 0.05,
      churnLinesSelf: 4,
      churnLinesOthers: 6,
      commitsReverted: 1,
      filesTouched: 7,
      prsOpened: 4,
      prsMerged: 4,
      prsByKind: { feat: 3, fix: 1 },
      prMedianHoursToMerge: 20,
      issuesClosed: 1,
      issuesClosedWeighted: 3.5,
      reviewsSubstantive: 1,
      reviewsApprovalOnly: 1,
      reviewsTotal: 4,
      prsReviewed: 2,
      authorsReviewed: 1,
      firstResponses: 1,
      modulesTopOwner: 3,
      modulesSoleKnowledge: 2,
      tenureDays: 100,
      activeWeeks: 4,
      activeWeekRatio: 0.3,
    }),
    stats(runId, ids.bo, { commits: 3, prsMerged: 2, activeWeeks: 1 }),
    stats(runId, ids.cy, { commits: 1, prsMerged: 1, activeWeeks: 1 }),
    stats(runId, ids.robo, { isBot: true, commits: 9, prsMerged: 0 }),
    stats(runId, ids.dee, { commits: 2, prsMerged: 0, activeWeeks: 1 }),
    stats(older.id, ids.zed, { commits: 1, prsMerged: 0 }),
    // The same person in the older run, with different numbers: must never show up.
    stats(older.id, ids.ada, { commits: 999, prsMerged: 999, activeWeeks: 999 }),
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
      prsOpened: 1,
      prsMerged: 1,
      prsMergedFeat: 1,
      survivingLines: 10,
      linesAddedOwnership: 50,
    }),
    week(ids.ada, '2025-12-01', {
      commits: 2,
      linesAddedEffective: 20,
      linesDeletedEffective: 5,
      prsOpened: 1,
      prsMerged: 1,
      prsMergedFix: 1,
      survivingLines: 30,
      linesAddedOwnership: 100,
      issuesClosed: 1,
      issuesClosedWeighted: 3.5,
    }),
    week(ids.ada, '2026-01-05', {
      commits: 4,
      linesAddedEffective: 40,
      linesDeletedEffective: 10,
      prsOpened: 2,
      prsMerged: 2,
      prsMergedFeat: 2,
      survivingLines: 30,
      linesAddedOwnership: 60,
    }),
    week(ids.ada, '2026-03-02', {
      commits: 0,
      reviewsSubstantive: 1,
      reviewsApprovalOnly: 1,
      firstResponses: 1,
    }),
    // Bo, ahead of the run in a week that Ada has no row for.
    week(ids.bo, '2026-01-05', { commits: 3, prsMerged: 2 }),
  ]);

  // Areas: id, path, depth, parent, module?, own lines, bus factor, top owner, risk.
  const area = (
    id: number,
    path: string,
    depth: number,
    over: Partial<typeof runAreas.$inferInsert>,
  ) =>
    buildRunArea({
      runId,
      id,
      path,
      depth,
      name: path === '' ? 'gadgets' : (path.split('/').at(-1) ?? path),
      isModule: false,
      moduleKind: null,
      parentId: id === 0 ? null : 0,
      ...over,
    });
  await db.insert(runAreas).values([
    area(0, '', 0, { isModule: true, moduleKind: 'root', moduleOwnershipLines: 0 }),
    area(1, 'apps/web', 2, {
      isModule: true,
      moduleKind: 'manifest',
      moduleOwnershipLines: 400,
      busFactor: 1,
      topOwnerPersonId: ids.ada,
      topOwnerShare: 0.8,
      topOwnerLastActiveAt: new Date('2026-02-20T00:00:00Z'),
      risk: 'single_owner',
    }),
    area(2, 'apps/web/src/deep/x', 4, { ownershipLines: 100 }),
    area(3, 'libs/core', 2, {
      isModule: true,
      moduleKind: 'manifest',
      moduleOwnershipLines: 300,
      busFactor: 2,
      topOwnerPersonId: ids.bo,
      topOwnerShare: 0.4,
      risk: 'none',
    }),
    area(4, 'tools/old', 2, {
      isModule: true,
      moduleKind: 'manifest',
      moduleOwnershipLines: 250,
      busFactor: 1,
      topOwnerPersonId: ids.ada,
      topOwnerShare: 0.9,
      topOwnerLastActiveAt: new Date('2025-06-01T00:00:00Z'),
      risk: 'orphaned',
    }),
    area(5, 'tiny/mod', 2, {
      isModule: true,
      moduleKind: 'manifest',
      moduleOwnershipLines: 100,
      busFactor: 1,
      topOwnerPersonId: ids.ada,
      topOwnerShare: 1,
      risk: 'none',
    }),
  ]);
  const owned = (areaId: number, over: Partial<typeof runAreaPersonStats.$inferInsert>) =>
    buildRunAreaPersonStats({ runId, personId: ids.ada, areaId, ...over });
  await db.insert(runAreaPersonStats).values([
    owned(0, { survivingLines: 600, survivingShare: 0.6, linesAddedEffective: 110, commits: 11 }),
    owned(1, { survivingLines: 320, survivingShare: 0.8, linesAddedEffective: 110, commits: 11 }),
    owned(2, { survivingLines: 90, survivingShare: 0.9, linesAddedEffective: 30, commits: 2 }),
    owned(3, { survivingLines: 60, survivingShare: 0.2, linesAddedEffective: 5, commits: 1 }),
    owned(4, { survivingLines: 225, survivingShare: 0.9, linesAddedEffective: 0, commits: 0 }),
    owned(5, { survivingLines: 100, survivingShare: 1, linesAddedEffective: 0, commits: 0 }),
    // Another person's row: never part of Ada's profile.
    buildRunAreaPersonStats({ runId, personId: ids.bo, areaId: 3, survivingLines: 120 }),
  ]);
  // Weekly rows exist for the root, depth <= 2 and modules, never for the deep area 2.
  const areaWeek = (areaId: number, weekStart: string, lines: number) =>
    buildRunAreaPersonWeekly({
      runId,
      personId: ids.ada,
      areaId,
      week: weekStart,
      commits: 1,
      linesAddedEffective: lines,
    });
  await db
    .insert(runAreaPersonWeekly)
    .values([
      areaWeek(1, '2025-11-24', 50),
      areaWeek(1, '2025-12-01', 20),
      areaWeek(1, '2026-01-05', 40),
      areaWeek(3, '2026-01-05', 5),
    ]);

  const pr = (number: number, mergedAt: Date, title: string, author: number | null) =>
    buildPullRequest({
      repoId: REPO_ID,
      number,
      ghId: 9_100_000 + number,
      nodeId: `PR_${number}`,
      title,
      state: 'merged',
      authorPersonId: author,
      createdAt: new Date(mergedAt.getTime() - 2 * 86_400_000),
      updatedAtGh: mergedAt,
      mergedAt,
    });
  await db.insert(pullRequests).values([
    pr(1, new Date('2025-11-26T10:00:00Z'), 'feat: one', ids.ada),
    pr(2, new Date('2025-12-03T10:00:00Z'), 'fix: two', ids.ada),
    pr(3, new Date('2026-01-07T10:00:00Z'), 'feat: three', ids.ada),
    pr(4, new Date('2026-01-08T10:00:00Z'), 'feat: four <b>bold</b>', ids.ada),
    {
      ...pr(5, new Date('2026-03-03T10:00:00Z'), 'docs: five', ids.bo),
      firstResponderPersonId: ids.ada,
    },
    pr(6, new Date('2026-01-09T10:00:00Z'), 'chore: bump deps', ids.robo),
    pr(7, new Date('2026-03-03T11:00:00Z'), 'fix: seven', ids.bo),
    // Ingested by a newer, unfinished run: not part of this one.
    pr(8, AFTER_SYNC, 'feat: eight', ids.bo),
  ]);
  await db.insert(runPrs).values([
    buildRunPr({ runId, prNumber: 1, kind: 'feat', linesEffective: 30, moduleAreaIds: [1] }),
    buildRunPr({ runId, prNumber: 2, kind: 'fix', linesEffective: 10, moduleAreaIds: [1, 3] }),
    buildRunPr({
      runId,
      prNumber: 3,
      kind: 'feat',
      linesEffective: 500,
      moduleAreaIds: [1],
      isReverted: true,
    }),
    buildRunPr({ runId, prNumber: 4, kind: 'feat', linesEffective: 120, moduleAreaIds: [1] }),
    buildRunPr({ runId, prNumber: 5, kind: 'docs', linesEffective: 5, moduleAreaIds: [] }),
    buildRunPr({ runId, prNumber: 6, kind: 'chore' }),
    buildRunPr({ runId, prNumber: 7, kind: 'fix', linesEffective: 8 }),
  ]);
  await db
    .insert(runPrCredits)
    .values([
      buildRunPrCredit({ runId, prNumber: 1, personId: ids.ada }),
      buildRunPrCredit({ runId, prNumber: 2, personId: ids.ada }),
      buildRunPrCredit({ runId, prNumber: 3, personId: ids.ada }),
      buildRunPrCredit({ runId, prNumber: 4, personId: ids.ada }),
      buildRunPrCredit({ runId, prNumber: 4, personId: ids.cy, role: 'coauthor' }),
      buildRunPrCredit({ runId, prNumber: 5, personId: ids.bo }),
      buildRunPrCredit({ runId, prNumber: 6, personId: ids.robo }),
      buildRunPrCredit({ runId, prNumber: 7, personId: ids.bo }),
    ]);
  await db.insert(prSummaries).values(
    buildPrSummary({
      repoId: REPO_ID,
      prNumber: 3,
      output: { one_line: 'Adds the third feature.', kind: 'feat', areas: [] },
    }),
  );

  const review = (over: Partial<typeof prReviews.$inferInsert> & { prNumber: number }) =>
    buildPrReview({ repoId: REPO_ID, reviewerPersonId: ids.ada, ...over });
  await db.insert(prReviews).values([
    // PR 5: a trivial comment, then a substantive one (one PR, two submissions), then a third
    // submission after the sync that belongs to a newer run.
    review({
      prNumber: 5,
      state: 'commented',
      submittedAt: new Date('2026-03-03T11:00:00Z'),
      isSubstantive: false,
    }),
    review({
      prNumber: 5,
      state: 'commented',
      submittedAt: new Date('2026-03-03T12:00:00Z'),
      inlineCommentCount: 2,
      isSubstantive: true,
    }),
    review({ prNumber: 5, state: 'commented', submittedAt: AFTER_SYNC, isSubstantive: true }),
    // PR 7: approved without a substantive review.
    review({ prNumber: 7, state: 'approved', submittedAt: new Date('2026-03-03T13:00:00Z') }),
    // Her own PR and a PR that is not in the run: neither counts.
    review({ prNumber: 1, state: 'approved', submittedAt: new Date('2025-11-27T10:00:00Z') }),
    review({
      prNumber: 8,
      state: 'commented',
      submittedAt: new Date('2026-03-03T09:00:00Z'),
      isSubstantive: true,
    }),
    // Someone else's review of PR 5.
    review({
      prNumber: 5,
      reviewerPersonId: ids.bo,
      state: 'commented',
      submittedAt: new Date('2026-03-03T12:30:00Z'),
      isSubstantive: true,
    }),
  ]);

  await db.insert(issues).values([
    buildIssue({
      repoId: REPO_ID,
      number: 50,
      title: 'Crash on save',
      state: 'closed',
      stateReason: 'completed',
      closedAt: new Date('2025-12-03T11:00:00Z'),
      commentCount: 2,
      reactionCount: 1,
      participantCount: 2,
    }),
    // Closed as not planned: not an issue the PR delivered.
    buildIssue({
      repoId: REPO_ID,
      number: 51,
      state: 'closed',
      stateReason: 'not_planned',
      closedAt: new Date('2026-01-07T11:00:00Z'),
    }),
    // Closed after the sync started: it belongs to a newer run.
    buildIssue({
      repoId: REPO_ID,
      number: 52,
      state: 'closed',
      stateReason: 'completed',
      closedAt: AFTER_SYNC,
    }),
  ]);
  await db
    .insert(prIssueLinks)
    .values([
      buildPrIssueLink({ repoId: REPO_ID, prNumber: 2, issueNumber: 50 }),
      buildPrIssueLink({ repoId: REPO_ID, prNumber: 3, issueNumber: 51 }),
      buildPrIssueLink({ repoId: REPO_ID, prNumber: 4, issueNumber: 52 }),
    ]);

  await db.insert(runFeatureClusters).values([
    buildRunFeatureCluster({
      runId,
      id: 1,
      personId: ids.ada,
      areaId: 1,
      name: 'Web features',
      prNumbers: [3, 4],
      kindCounts: { feat: 2 },
      firstMergedAt: new Date('2026-01-07T10:00:00Z'),
      lastMergedAt: new Date('2026-01-08T10:00:00Z'),
    }),
    buildRunFeatureCluster({
      runId,
      id: 2,
      personId: ids.ada,
      areaId: 1,
      name: 'Other work in apps/web',
      prNumbers: [1],
      kindCounts: { feat: 1 },
    }),
    // Repo-level cluster and someone else's: not Ada's.
    buildRunFeatureCluster({ runId, id: 3, personId: null, areaId: 1, name: 'Repo level' }),
    buildRunFeatureCluster({ runId, id: 4, personId: ids.bo, areaId: 3, name: "Bo's work" }),
  ]);
  await db.insert(runPersonNarratives).values([
    buildRunPersonNarrative({
      runId,
      personId: ids.ada,
      narrative: {
        headline: { text: 'Ada built the web app.', prs: [3] },
        themes: [{ title: 'Features', description: 'Shipped features.', prs: [3, 4] }],
        notable: [{ claim: 'Wrote the first feature.', prs: [1] }],
      },
      claimsTotal: 4,
      claimsDropped: 1,
    }),
    // Malformed: nothing usable in it.
    buildRunPersonNarrative({ runId, personId: ids.bo, narrative: { headline: 42, themes: 'x' } }),
  ]);
  return { runId, otherRunId: older.id, ...ids };
}

const SCOPE = { tab: 'overview', metric: 'prs' } as const;

async function profile(
  fixture: Fixture,
  who: keyof Omit<Fixture, 'runId' | 'otherRunId'>,
  over: Partial<Parameters<typeof getPersonInRepo>[1]> = {},
): Promise<PersonInRepo> {
  const result = await getPersonInRepo(db, {
    runId: fixture.runId,
    personId: fixture[who],
    range: 'all',
    ...SCOPE,
    ...over,
  });
  if (!result) throw new Error('no profile');
  return result;
}

function overviewOf(result: PersonInRepo): PersonOverview {
  if (result.tab !== 'overview') throw new Error('not the overview');
  return result.overview;
}

describe('parsePersonSlug', () => {
  test('accepts logins, bot logins and ~ids, and rejects anything else', () => {
    expect(parsePersonSlug('ada-l')).toEqual({ kind: 'login', login: 'ada-l' });
    expect(parsePersonSlug('renovate[bot]')).toEqual({ kind: 'login', login: 'renovate[bot]' });
    expect(parsePersonSlug('~42')).toEqual({ kind: 'id', id: 42 });
    for (const bad of [
      '',
      '~',
      '~0',
      '~abc',
      '~1.5',
      '~12345678901234567',
      '-x',
      'a b',
      'a/b',
      "a'--",
    ]) {
      expect(parsePersonSlug(bad), bad).toBeNull();
    }
  });
});

describe('resolvePersonInRun', () => {
  test('finds people by login (any case), by id, and labels unlinked people and bots', async () => {
    const f = await seedFixture();
    const byLogin = await resolvePersonInRun(db, { runId: f.runId, slug: 'ADA-l' });
    expect(byLogin).toMatchObject({
      personId: f.ada,
      identity: 'Ada-L',
      kind: 'user',
      isBot: false,
      displayName: 'Ada Lovelace',
    });
    // `~id` for a person with a login resolves to the canonical identity, so the page redirects.
    expect((await resolvePersonInRun(db, { runId: f.runId, slug: `~${f.ada}` }))?.identity).toBe(
      'Ada-L',
    );
    expect(await resolvePersonInRun(db, { runId: f.runId, slug: `~${f.cy}` })).toMatchObject({
      identity: `~${f.cy}`,
      kind: 'unlinked',
    });
    expect(await resolvePersonInRun(db, { runId: f.runId, slug: `~${f.dee}` })).toMatchObject({
      identity: `~${f.dee}`,
      login: null,
    });
    expect(await resolvePersonInRun(db, { runId: f.runId, slug: 'robo[bot]' })).toMatchObject({
      isBot: true,
      kind: 'bot',
    });
  });

  test('is scoped to the run: a person with no row in it, an unknown login and a bad slug are null', async () => {
    const f = await seedFixture();
    expect(await resolvePersonInRun(db, { runId: f.runId, slug: 'zed' })).toBeNull();
    expect(await resolvePersonInRun(db, { runId: f.otherRunId, slug: 'zed' })).not.toBeNull();
    expect(await resolvePersonInRun(db, { runId: f.runId, slug: 'nobody' })).toBeNull();
    expect(await resolvePersonInRun(db, { runId: f.runId, slug: '~999999999' })).toBeNull();
    expect(await resolvePersonInRun(db, { runId: f.runId, slug: 'a/b' })).toBeNull();
  });
});

describe('getPersonInRepo: header and unknown input', () => {
  test('returns null for an unknown run, an unfinished run and a person without a row', async () => {
    const f = await seedFixture();
    const call = (runId: string, personId: number) =>
      getPersonInRepo(db, { runId, personId, range: 'all', ...SCOPE });
    expect(await call('00000000-0000-7000-8000-000000000000', f.ada)).toBeNull();
    expect(await call(f.runId, f.zed)).toBeNull();
    await db.update(runs).set({ status: 'running', finishedAt: null }).where(eq(runs.id, f.runId));
    expect(await call(f.runId, f.ada)).toBeNull();
  });

  test('header facts are the all-time stats row of this run only', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'ada');
    expect(result.header).toMatchObject({ activeWeeks: 4, prsMerged: 4, reviewsSubstantive: 1 });
    expect(result.person).toMatchObject({ identity: 'Ada-L', isBot: false });
    expect(result.range).toBeNull();
    // The older run says 999 for the same person; it is another run.
    expect(overviewOf(result).facts.commits).toBe(11);
  });

  test('a bot is reachable and flagged', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'robo');
    expect(result.person.isBot).toBe(true);
    expect(overviewOf(result).facts.commits).toBe(9);
  });
});

describe('overview facts', () => {
  test('all time: the stats row, with kinds, reviews and sustainability', async () => {
    const f = await seedFixture();
    const { facts } = overviewOf(await profile(f, 'ada'));
    expect(facts).toMatchObject({
      commits: 11,
      linesAdded: 110,
      linesDeleted: 15,
      prsMerged: 4,
      prsOpened: 4,
      issuesClosed: 1,
      reviewsSubstantive: 1,
      reviewsApprovalOnly: 1,
      authorsReviewed: 1,
      firstResponses: 1,
      activeWeeks: 4,
      modulesSoleKnowledge: 2,
      modulesTopOwner: 3,
      survivingLines: 70,
      commitsReverted: 1,
      medianHoursToMerge: 20,
    });
    expect(facts.prsByKind).toEqual([
      { kind: 'feat', count: 3 },
      { kind: 'fix', count: 1 },
    ]);
    expect(facts.survivalRate).toBeCloseTo(1 / 3, 6);
  });

  test('90d: weekly sums for the snapped weeks, with distinct reviewed authors counted', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'ada', { range: '90d' });
    expect(result.range).toMatchObject({
      param: '90d',
      fromWeek: '2025-12-01',
      toWeek: '2026-03-02',
    });
    const { facts } = overviewOf(result);
    // The 2025-11-24 row is outside the range.
    expect(facts).toMatchObject({
      commits: 6,
      linesAdded: 60,
      linesDeleted: 15,
      prsMerged: 3,
      prsOpened: 3,
      issuesClosed: 1,
      reviewsSubstantive: 1,
      reviewsApprovalOnly: 1,
      authorsReviewed: 1,
      firstResponses: 1,
      activeWeeks: 3,
      survivingLines: 60,
    });
    expect(facts.prsByKind).toEqual([
      { kind: 'feat', count: 2 },
      { kind: 'fix', count: 1 },
    ]);
    expect(facts.issuesClosedWeighted).toBeCloseTo(3.5, 6);
    // Survival of code written in the range: 60 alive of 160 written.
    expect(facts.survivalRate).toBeCloseTo(60 / 160, 6);
    // Snapshots and all-time context ignore the range.
    expect(facts.survivingShare).toBe(0.6);
    expect(facts.modulesSoleKnowledge).toBe(2);
    expect(facts.tenureDays).toBe(100);
    expect(facts.commitsReverted).toBe(1);
  });

  test('a range that covers everything gives the all-time figures', async () => {
    const f = await seedFixture();
    const all = overviewOf(await profile(f, 'ada')).facts;
    const covering = overviewOf(await profile(f, 'ada', { range: '2020-01..2030-12' })).facts;
    expect(covering).toEqual(all);
  });

  test('a range with no activity gives zeros and no survival rate', async () => {
    const f = await seedFixture();
    const { facts, weeks } = overviewOf(await profile(f, 'ada', { range: '2024-01..2024-02' }));
    expect(facts).toMatchObject({
      commits: 0,
      prsMerged: 0,
      activeWeeks: 0,
      reviewsSubstantive: 0,
    });
    expect(facts.prsByKind).toEqual([]);
    expect(facts.survivalRate).toBeNull();
    expect(weeks).toEqual([]);
  });

  test('the weekly series is dense, from the first week to the week the run finished', async () => {
    const f = await seedFixture();
    const overview = overviewOf(await profile(f, 'ada'));
    expect(overview.weeks[0]).toBe('2025-11-24');
    expect(overview.weeks.at(-1)).toBe('2026-03-02');
    expect(overview.weeks).toHaveLength(15);
    expect(overview.weekly.commits.reduce((a, b) => a + b, 0)).toBe(11);
    expect(overview.weekly.prs.reduce((a, b) => a + b, 0)).toBe(4);
    expect(overview.weekly.reviews.reduce((a, b) => a + b, 0)).toBe(1);
    expect(overview.activeWeek.filter(Boolean)).toHaveLength(4);
    // The week the run finished is incomplete, so sparklines stop before it.
    expect(overview.sparkWeekCount).toBe(14);
  });
});

describe('overview evidence', () => {
  test('footprint lists modules (not the root) by this person surviving lines', async () => {
    const f = await seedFixture();
    const { evidence } = overviewOf(await profile(f, 'ada'));
    expect(
      evidence.footprintAreas.map((area) => [area.path, area.survivingLines, area.share]),
    ).toEqual([
      ['apps/web', 320, 0.8],
      ['tools/old', 225, 0.9],
      ['tiny/mod', 100, 1],
      ['libs/core', 60, 0.2],
    ]);
  });

  test('knowledge concentration lists the single-owner modules, by path, and skips small ones', async () => {
    const f = await seedFixture();
    const { evidence } = overviewOf(await profile(f, 'ada'));
    expect(evidence.soleKnowledgeTotal).toBe(2);
    expect(evidence.soleKnowledge.map((m) => [m.path, m.risk, m.ownershipLines])).toEqual([
      ['apps/web', 'single_owner', 400],
      ['tools/old', 'orphaned', 250],
    ]);
    // tiny/mod is below the 200-line rule, libs/core has two owners, Bo owns neither alone.
    const bo = overviewOf(await profile(f, 'bo')).evidence;
    expect(bo.soleKnowledge).toEqual([]);
  });

  test('delivery evidence: largest credited PRs of the run, reverted PRs, and issues the PRs closed', async () => {
    const f = await seedFixture();
    const { evidence } = overviewOf(await profile(f, 'ada'));
    expect(evidence.largestPrs.map((pr) => [pr.number, pr.linesEffective])).toEqual([
      [3, 500],
      [4, 120],
      [1, 30],
      [2, 10],
    ]);
    expect(evidence.revertedPrs.map((pr) => pr.number)).toEqual([3]);
    // Issue 51 was closed as not planned and 52 after the sync started.
    expect(evidence.closedIssues).toEqual([
      { number: 50, title: 'Crash on save', weight: expect.closeTo(3.3219, 3) },
    ]);
  });

  test('evidence follows the range', async () => {
    const f = await seedFixture();
    const { evidence } = overviewOf(await profile(f, 'ada', { range: '90d' }));
    expect(evidence.largestPrs.map((pr) => pr.number)).toEqual([3, 4, 2]);
    const none = overviewOf(await profile(f, 'ada', { range: '2024-01..2024-02' })).evidence;
    expect(none.largestPrs).toEqual([]);
    expect(none.closedIssues).toEqual([]);
    expect(none.reviewedPrs).toEqual([]);
  });

  test('collaboration evidence: PRs reviewed with the substantive marker and first responder, own PRs, other runs and later reviews excluded', async () => {
    const f = await seedFixture();
    const { evidence } = overviewOf(await profile(f, 'ada'));
    expect(
      evidence.reviewedPrs.map((pr) => [
        pr.number,
        pr.marker,
        pr.firstResponder,
        pr.author?.displayName,
      ]),
    ).toEqual([
      [7, 'approval', false, 'Bo'],
      [5, 'substantive', true, 'Bo'],
    ]);
  });

  test('clusters are the person own, biggest first, and the narrative is parsed', async () => {
    const f = await seedFixture();
    const { clusters, narrative } = overviewOf(await profile(f, 'ada'));
    expect(clusters.map((c) => [c.name, c.prNumbers, c.areaPath])).toEqual([
      ['Web features', [3, 4], 'apps/web'],
      ['Other work in apps/web', [1], 'apps/web'],
    ]);
    expect(narrative).toMatchObject({
      headline: { text: 'Ada built the web app.', prs: [3] },
      themes: [{ title: 'Features', prs: [3, 4] }],
      notable: [{ claim: 'Wrote the first feature.', prs: [1] }],
      claimsTotal: 4,
      claimsDropped: 1,
    });
  });

  test('a malformed narrative is treated as absent, and no row means none', async () => {
    const f = await seedFixture();
    expect(overviewOf(await profile(f, 'bo')).narrative).toBeNull();
    expect(overviewOf(await profile(f, 'cy')).narrative).toBeNull();
  });
});

describe('prs tab', () => {
  test('lists credited merged PRs newest first, with role, kind, areas and the summary', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'ada', { tab: 'prs' });
    if (result.tab !== 'prs') throw new Error('wrong tab');
    expect(result.prs.total).toBe(4);
    expect(result.prs.rows.map((row) => row.number)).toEqual([4, 3, 2, 1]);
    expect(result.prs.rows[1]).toMatchObject({
      kind: 'feat',
      role: 'author',
      summary: 'Adds the third feature.',
      areas: [{ path: 'apps/web', name: 'web' }],
    });
    expect(result.prs.rows[2]?.areas.map((a) => a.path)).toEqual(['apps/web', 'libs/core']);
    // Titles are data, not markup: the DTO keeps them verbatim for the page to escape.
    expect(result.prs.rows[0]?.title).toBe('feat: four <b>bold</b>');
  });

  test('a summary of another prompt version is not shown', async () => {
    const f = await seedFixture();
    await db.execute(sql`UPDATE pr_summaries SET prompt_version = 'pr-summary@0'`);
    const result = await profile(f, 'ada', { tab: 'prs' });
    if (result.tab !== 'prs') throw new Error('wrong tab');
    expect(result.prs.rows.every((row) => row.summary === null)).toBe(true);
  });

  test('a co-author sees the PR with the coauthor role', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'cy', { tab: 'prs' });
    if (result.tab !== 'prs') throw new Error('wrong tab');
    expect(result.prs.rows.map((row) => [row.number, row.role])).toEqual([[4, 'coauthor']]);
  });

  test('sorts by an allowlisted key and direction, and follows the range', async () => {
    const f = await seedFixture();
    const sorted = await profile(f, 'ada', { tab: 'prs', sort: 'lines', dir: 'desc' });
    if (sorted.tab !== 'prs') throw new Error('wrong tab');
    expect(sorted.prs.rows.map((row) => row.number)).toEqual([3, 4, 1, 2]);
    const byNumber = await profile(f, 'ada', { tab: 'prs', sort: 'number', dir: 'asc' });
    if (byNumber.tab !== 'prs') throw new Error('wrong tab');
    expect(byNumber.prs.rows.map((row) => row.number)).toEqual([1, 2, 3, 4]);
    const ranged = await profile(f, 'ada', { tab: 'prs', range: '90d' });
    if (ranged.tab !== 'prs') throw new Error('wrong tab');
    expect(ranged.prs.rows.map((row) => row.number)).toEqual([4, 3, 2]);
    // The list is the same set the PRs merged card counts.
    expect(ranged.prs.total).toBe(
      overviewOf(await profile(f, 'ada', { range: '90d' })).facts.prsMerged,
    );
  });

  test('an unknown sort key falls back to the default order instead of reaching the query', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'ada', { tab: 'prs', sort: 'x; drop table people' });
    if (result.tab !== 'prs') throw new Error('wrong tab');
    expect(result.prs.rows.map((row) => row.number)).toEqual([4, 3, 2, 1]);
  });

  test('a PR from a newer run that is credited to the person is not listed', async () => {
    const f = await seedFixture();
    // PR 8 is in the base table but not in this run's `run_prs`; a stray credit must not show it.
    await db
      .insert(runPrCredits)
      .values(buildRunPrCredit({ runId: f.runId, prNumber: 8, personId: f.ada }));
    const result = await profile(f, 'ada', { tab: 'prs' });
    if (result.tab !== 'prs') throw new Error('wrong tab');
    expect(result.prs.rows.map((row) => row.number)).not.toContain(8);
  });
});

describe('reviews tab', () => {
  test('one row per PR the person reviewed, counted as METRICS 5.1 says', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'ada', { tab: 'reviews' });
    if (result.tab !== 'reviews') throw new Error('wrong tab');
    expect(result.reviews.total).toBe(2);
    expect(
      result.reviews.rows.map((row) => [
        row.number,
        row.marker,
        row.firstResponder,
        row.submissions,
      ]),
    ).toEqual([
      // The submission after the sync is not counted.
      [7, 'approval', false, 1],
      [5, 'substantive', true, 2],
    ]);
    const facts = overviewOf(await profile(f, 'ada')).facts;
    expect(result.reviews.rows.filter((r) => r.marker === 'substantive')).toHaveLength(
      facts.reviewsSubstantive,
    );
    expect(result.reviews.rows.filter((r) => r.marker === 'approval')).toHaveLength(
      facts.reviewsApprovalOnly,
    );
  });

  test('sorts by author and number, and a range outside the reviews is empty', async () => {
    const f = await seedFixture();
    const byNumber = await profile(f, 'ada', { tab: 'reviews', sort: 'number', dir: 'asc' });
    if (byNumber.tab !== 'reviews') throw new Error('wrong tab');
    expect(byNumber.reviews.rows.map((row) => row.number)).toEqual([5, 7]);
    const byAuthor = await profile(f, 'ada', { tab: 'reviews', sort: 'author', dir: 'asc' });
    if (byAuthor.tab !== 'reviews') throw new Error('wrong tab');
    // Both PRs are Bo's: the tie goes to the newest PR.
    expect(byAuthor.reviews.rows.map((row) => row.number)).toEqual([7, 5]);
    const empty = await profile(f, 'ada', { tab: 'reviews', range: '2025-01..2025-06' });
    if (empty.tab !== 'reviews') throw new Error('wrong tab');
    expect(empty.reviews.rows).toEqual([]);
  });
});

describe('areas tab', () => {
  test('all time: surviving lines, share and the stats row effective lines, with module tiles', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'ada', { tab: 'areas' });
    if (result.tab !== 'areas') throw new Error('wrong tab');
    expect(result.areas.total).toBe(6);
    expect(result.areas.rows.slice(0, 3).map((row) => [row.path, row.survivingLines])).toEqual([
      ['', 600],
      ['apps/web', 320],
      ['tools/old', 225],
    ]);
    expect(result.areas.rows[0]?.name).toBe('(root)');
    expect(result.areas.rangeLimited).toBe(false);
    // Tiles: every module with lines of its own, with Ada's share (0 where she owns nothing).
    expect(result.areas.modules.map((m) => [m.path, m.lines, m.share, m.risk])).toEqual([
      ['apps/web', 400, 0.8, 'single_owner'],
      ['libs/core', 300, 0.2, 'none'],
      ['tools/old', 250, 0.9, 'orphaned'],
      ['tiny/mod', 100, 1, 'none'],
    ]);
  });

  test('in a range, effective lines come from the weekly rows and deep non-module areas have none', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'ada', {
      tab: 'areas',
      range: '90d',
      sort: 'area',
      dir: 'asc',
    });
    if (result.tab !== 'areas') throw new Error('wrong tab');
    const lines = Object.fromEntries(result.areas.rows.map((row) => [row.path, row.linesAdded]));
    expect(lines['apps/web']).toBe(60);
    expect(lines['libs/core']).toBe(5);
    expect(lines['tools/old']).toBe(0);
    expect(lines['apps/web/src/deep/x']).toBeNull();
    expect(result.areas.rangeLimited).toBe(true);
    expect(result.areas.rows.map((row) => row.path)).toEqual([
      '',
      'apps/web',
      'apps/web/src/deep/x',
      'libs/core',
      'tiny/mod',
      'tools/old',
    ]);
    // Snapshots do not move with the range.
    expect(result.areas.rows.find((row) => row.path === 'apps/web')?.survivingLines).toBe(320);
  });

  test('another person has only their own rows', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'bo', { tab: 'areas' });
    if (result.tab !== 'areas') throw new Error('wrong tab');
    expect(result.areas.rows.map((row) => [row.path, row.survivingLines])).toEqual([
      ['libs/core', 120],
    ]);
  });
});

describe('run scoping', () => {
  test('rows of another run for the same people never leak into the profile', async () => {
    const f = await seedFixture();
    // Give the older run its own rows for Ada in every table the profile reads.
    await db.insert(runPrs).values(buildRunPr({ runId: f.otherRunId, prNumber: 3, kind: 'fix' }));
    await db
      .insert(runPrCredits)
      .values(buildRunPrCredit({ runId: f.otherRunId, prNumber: 3, personId: f.ada }));
    await db.insert(runPersonWeekly).values(
      buildRunPersonWeekly({
        runId: f.otherRunId,
        personId: f.ada,
        week: '2026-01-05',
        commits: 500,
      }),
    );
    await db.insert(runAreas).values(
      buildRunArea({
        runId: f.otherRunId,
        id: 9,
        path: 'old/area',
        depth: 2,
        isModule: true,
        moduleOwnershipLines: 900,
        busFactor: 1,
        topOwnerPersonId: f.ada,
      }),
    );
    const overview = overviewOf(await profile(f, 'ada'));
    expect(overview.facts.commits).toBe(11);
    expect(overview.weekly.commits.reduce((a, b) => a + b, 0)).toBe(11);
    expect(overview.evidence.soleKnowledge.map((m) => m.path)).toEqual(['apps/web', 'tools/old']);
    // Asked about the older run, the same person has only that run's rows.
    const older = await getPersonInRepo(db, {
      runId: f.otherRunId,
      personId: f.ada,
      range: 'all',
      ...SCOPE,
    });
    expect(older && overviewOf(older).facts.commits).toBe(999);
    expect(older && overviewOf(older).evidence.soleKnowledge.map((m) => m.path)).toEqual([
      'old/area',
    ]);
  });

  test('base-table reads stop at the run sync: a PR merged and a review submitted after it are not counted', async () => {
    const f = await seedFixture();
    await db
      .update(runs)
      .set({ githubSyncedAt: new Date('2026-01-08T00:00:00Z') })
      .where(eq(runs.id, f.runId));
    const reviews = await profile(f, 'ada', { tab: 'reviews' });
    if (reviews.tab !== 'reviews') throw new Error('wrong tab');
    // Every review of Ada's is after 2026-01-08.
    expect(reviews.reviews.rows).toEqual([]);
    const prs = await profile(f, 'ada', { tab: 'prs' });
    if (prs.tab !== 'prs') throw new Error('wrong tab');
    expect(prs.prs.rows.map((row) => row.number)).toEqual([3, 2, 1]);
  });
});

describe('sort keys', () => {
  test('every allowlisted sort runs, in both directions, on every table tab', async () => {
    const f = await seedFixture();
    const tabs = [
      ['prs', PERSON_PRS_SORTS],
      ['reviews', PERSON_REVIEWS_SORTS],
      ['areas', PERSON_AREAS_SORTS],
    ] as const;
    for (const [tab, sorts] of tabs) {
      for (const sort of sorts) {
        for (const dir of ['asc', 'desc'] as const) {
          const result = await profile(f, 'ada', { tab, sort, dir });
          expect(result.tab, `${tab}/${sort}/${dir}`).toBe(tab);
        }
      }
    }
  });

  test('inherited object keys are not sort keys: they fall back to the default order', async () => {
    const f = await seedFixture();
    for (const sort of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const prs = await profile(f, 'ada', { tab: 'prs', sort });
      if (prs.tab !== 'prs') throw new Error('wrong tab');
      expect(prs.prs.rows.map((row) => row.number)).toEqual([4, 3, 2, 1]);
      const reviews = await profile(f, 'ada', { tab: 'reviews', sort });
      if (reviews.tab !== 'reviews') throw new Error('wrong tab');
      expect(reviews.reviews.rows.map((row) => row.number)).toEqual([7, 5]);
      const areas = await profile(f, 'ada', { tab: 'areas', sort });
      if (areas.tab !== 'areas') throw new Error('wrong tab');
      expect(areas.areas.rows[0]?.path).toBe('');
    }
  });
});

describe('reverted PRs', () => {
  test('are listed all time, like the reverted commits they illustrate, whatever the range', async () => {
    const f = await seedFixture();
    const ranged = overviewOf(await profile(f, 'ada', { range: '2024-01..2024-02' }));
    expect(ranged.evidence.revertedPrs.map((pr) => pr.number)).toEqual([3]);
    expect(ranged.evidence.largestPrs).toEqual([]);
  });
});

describe('reviews by bots', () => {
  test('a bot has no reviews: its tab and its partners are empty', async () => {
    const f = await seedFixture();
    await db.insert(prReviews).values([
      buildPrReview({
        repoId: REPO_ID,
        prNumber: 1,
        reviewerPersonId: f.robo,
        state: 'commented',
        submittedAt: new Date('2025-11-27T10:00:00Z'),
        inlineCommentCount: 3,
        isSubstantive: true,
      }),
    ]);
    const tab = await profile(f, 'robo', { tab: 'reviews' });
    if (tab.tab !== 'reviews') throw new Error('wrong tab');
    expect(tab.reviews).toMatchObject({ rows: [], total: 0 });
    expect(overviewOf(await profile(f, 'robo')).collaborators).toEqual({
      reviews: [],
      reviewedBy: [],
      reviewsTotal: 0,
      reviewedByTotal: 0,
    });
  });
});

describe('areas tab: nested modules, empty rows and single-child chains', () => {
  async function addAreas(f: Fixture) {
    const area = (id: number, path: string, depth: number, parentId: number, over: object) =>
      buildRunArea({
        runId: f.runId,
        id,
        path,
        depth,
        parentId,
        name: path.split('/').at(-1) ?? path,
        isModule: false,
        moduleKind: null,
        ...over,
      });
    await db.insert(runAreas).values([
      // Two modules nested in apps/web, the second inside the first.
      area(6, 'apps/web/widgets', 3, 1, {
        isModule: true,
        moduleKind: 'manifest',
        moduleOwnershipLines: 100,
      }),
      area(7, 'apps/web/widgets/inner', 4, 6, {
        isModule: true,
        moduleKind: 'manifest',
        moduleOwnershipLines: 50,
      }),
      // A chain: `chain` has one child, `chain/a`, which holds the same lines; `chain/a` has two.
      area(8, 'chain', 1, 0, {}),
      area(9, 'chain/a', 2, 8, {}),
      area(10, 'chain/a/x', 3, 9, {}),
      area(11, 'chain/a/y', 3, 9, {}),
      // A directory with one child but lines of its own: kept.
      area(12, 'solo', 1, 0, {}),
      area(13, 'solo/only', 2, 12, {}),
    ]);
    const owned = (areaId: number, lines: number) =>
      buildRunAreaPersonStats({
        runId: f.runId,
        personId: f.ada,
        areaId,
        survivingLines: lines,
        survivingShare: lines / 1000,
      });
    await db
      .insert(runAreaPersonStats)
      .values([
        owned(6, 40),
        owned(7, 10),
        owned(8, 50),
        owned(9, 50),
        owned(10, 30),
        owned(11, 20),
        owned(12, 70),
        owned(13, 60),
      ]);
    // Nothing is left of her code in the deep area: it is not an area where she has code.
    await db
      .update(runAreaPersonStats)
      .set({ survivingLines: 0, survivingShare: 0 })
      .where(and(eq(runAreaPersonStats.runId, f.runId), eq(runAreaPersonStats.areaId, 2)));
  }

  test("a module tile is the person's share of its own files: nested modules are not counted", async () => {
    const f = await seedFixture();
    await addAreas(f);
    const result = await profile(f, 'ada', { tab: 'areas' });
    if (result.tab !== 'areas') throw new Error('wrong tab');
    const share = Object.fromEntries(result.areas.modules.map((m) => [m.path, m.share]));
    // apps/web: (320 in the subtree - 40 in widgets) / 400 own lines. Only the directly nested
    // module counts, so inner's 10 are not taken off twice.
    expect(share['apps/web']).toBeCloseTo(0.7, 10);
    // widgets: (40 - 10 in inner) / 100.
    expect(share['apps/web/widgets']).toBeCloseTo(0.3, 10);
    expect(share['apps/web/widgets/inner']).toBeCloseTo(0.2, 10);
    // Modules without nested modules keep surviving lines over own lines.
    expect(share['libs/core']).toBeCloseTo(0.2, 10);
    expect(share['tiny/mod']).toBe(1);
    // A share is never negative or above one, whatever the data says.
    for (const value of Object.values(share)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  test('a module the person owns nothing of is drawn with no share', async () => {
    const f = await seedFixture();
    const result = await profile(f, 'bo', { tab: 'areas' });
    if (result.tab !== 'areas') throw new Error('wrong tab');
    const share = Object.fromEntries(result.areas.modules.map((m) => [m.path, m.share]));
    expect(share['apps/web']).toBe(0);
    expect(share['libs/core']).toBeCloseTo(0.4, 10);
  });

  test('only areas with surviving lines are listed, and a chain of single children is listed once', async () => {
    const f = await seedFixture();
    await addAreas(f);
    const result = await profile(f, 'ada', { tab: 'areas', sort: 'area', dir: 'asc' });
    if (result.tab !== 'areas') throw new Error('wrong tab');
    const paths = result.areas.rows.map((row) => row.path);
    // Area 2 has no lines left; `chain` (one child, the same 50 lines) is its child `chain/a`.
    expect(paths).not.toContain('apps/web/src/deep/x');
    expect(paths).not.toContain('chain');
    expect(paths).toContain('chain/a');
    expect(paths).toContain('chain/a/x');
    // `solo` holds 70, its only child 60: different lines, so both stay.
    expect(paths).toContain('solo');
    expect(paths).toContain('solo/only');
    expect(result.areas.total).toBe(paths.length);
  });
});

describe('review partners (works most with)', () => {
  async function addReviews(f: Fixture) {
    const at = (iso: string) => new Date(iso);
    const review = (
      prNumber: number,
      reviewer: number,
      over: Partial<typeof prReviews.$inferInsert>,
    ) =>
      buildPrReview({
        repoId: REPO_ID,
        prNumber,
        reviewerPersonId: reviewer,
        state: 'commented',
        submittedAt: at('2026-01-10T10:00:00Z'),
        ...over,
      });
    await db.insert(prReviews).values([
      // Reviews of Ada's PRs. Bo: PR 3 substantive, PR 4 approval only -> 2 PRs, 1 substantive.
      review(3, f.bo, { inlineCommentCount: 2, isSubstantive: true }),
      review(4, f.bo, { state: 'approved', submittedAt: at('2026-01-11T10:00:00Z') }),
      // Cy (unlinked) approved PR 2 -> 1 PR, 0 substantive; a trivial comment on PR 3 adds nothing.
      review(2, f.cy, { state: 'approved', submittedAt: at('2025-12-04T10:00:00Z') }),
      review(3, f.cy, { isSubstantive: false }),
      // The bot's substantive review does not make it a partner.
      review(3, f.robo, { inlineCommentCount: 5, isSubstantive: true }),
      // After the sync: another run's.
      review(2, f.bo, { submittedAt: AFTER_SYNC, isSubstantive: true }),
      // Ada reviewing the bot's PR 6: the bot is not a partner.
      review(6, f.ada, { inlineCommentCount: 1, isSubstantive: true }),
    ]);
  }

  test('both directions, counted once per PR, with bots, self-reviews, later reviews and other runs left out', async () => {
    const f = await seedFixture();
    await addReviews(f);
    const { collaborators } = overviewOf(await profile(f, 'ada'));
    // Ada reviewed Bo's PR 5 (substantive; the review after the sync does not matter) and PR 7
    // (approval); her review of PR 8 (not in the run) and of the bot's PR 6 do not count.
    expect(collaborators.reviews).toMatchObject([
      { personId: f.bo, identity: 'bo', displayName: 'Bo', prs: 2, substantive: 1 },
    ]);
    expect(collaborators.reviewsTotal).toBe(1);
    // Bo's two PRs, then Cy (an unlinked person is addressed by id) with one approval.
    expect(collaborators.reviewedBy).toMatchObject([
      { personId: f.bo, prs: 2, substantive: 1 },
      { personId: f.cy, identity: `~${f.cy}`, displayName: 'Cy', prs: 1, substantive: 0 },
    ]);
    expect(collaborators.reviewedByTotal).toBe(2);
    // Her review of her own PR 1 never makes her her own partner.
    expect(
      [...collaborators.reviews, ...collaborators.reviewedBy].some((p) => p.personId === f.ada),
    ).toBe(false);
  });

  test('a range filters on the time a PR is counted, and an empty range has no partners', async () => {
    const f = await seedFixture();
    await addReviews(f);
    // 90d starts 2025-12-01: all of the above except nothing is before it.
    const ninety = overviewOf(await profile(f, 'ada', { range: '90d' })).collaborators;
    expect(ninety.reviewedBy.map((p) => [p.displayName, p.prs])).toEqual([
      ['Bo', 2],
      ['Cy', 1],
    ]);
    // January only: Cy's approval (December) is out; Bo's two reviews are in.
    const january = overviewOf(
      await profile(f, 'ada', { range: '2026-01..2026-01' }),
    ).collaborators;
    expect(january.reviewedBy.map((p) => [p.displayName, p.prs])).toEqual([['Bo', 2]]);
    expect(january.reviews).toEqual([]);
    const none = overviewOf(await profile(f, 'ada', { range: '2024-01..2024-02' })).collaborators;
    expect(none).toEqual({ reviews: [], reviewedBy: [], reviewsTotal: 0, reviewedByTotal: 0 });
  });

  test('the cutoff: reviews submitted after the run sync are not counted', async () => {
    const f = await seedFixture();
    await addReviews(f);
    await db
      .update(runs)
      .set({ githubSyncedAt: new Date('2026-01-10T12:00:00Z') })
      .where(eq(runs.id, f.runId));
    const { collaborators } = overviewOf(await profile(f, 'ada'));
    // Bo's approval of PR 4 came on 2026-01-11, after the sync.
    expect(collaborators.reviewedBy.map((p) => [p.displayName, p.prs, p.substantive])).toEqual([
      ['Bo', 1, 1],
      ['Cy', 1, 0],
    ]);
    // Ada's own reviews (all in March) are after it.
    expect(collaborators.reviews).toEqual([]);
  });

  test('the top five are ordered by PRs, then substantive PRs, then name, with the total of all partners', async () => {
    const f = await seedFixture();
    const reviewers = await db
      .insert(people)
      .values(
        ['Quinn', 'Pat', 'Zoe', 'Abe', 'Mel', 'Ned', 'Ivy'].map((displayName, index) =>
          buildPerson({ login: `rev-${index}`, displayName }),
        ),
      )
      .returning({ id: people.id, displayName: people.displayName });
    await db.insert(runPersonStats).values(
      reviewers.map((row) =>
        buildRunPersonStats({
          runId: f.runId,
          personId: row.id,
          commits: 1,
          prsMerged: 0,
        }),
      ),
    );
    // Each reviewer approves the PR numbers given: Quinn 3 PRs, Pat and Zoe 2 (Zoe with a
    // substantive one), Abe, Mel, Ned and Ivy 1 each.
    const plan: Record<string, { pr: number; substantive?: boolean }[]> = {
      Quinn: [{ pr: 1 }, { pr: 2 }, { pr: 3 }],
      Pat: [{ pr: 1 }, { pr: 2 }],
      Zoe: [{ pr: 1, substantive: true }, { pr: 2 }],
      Abe: [{ pr: 4 }],
      Mel: [{ pr: 4 }],
      Ned: [{ pr: 4 }],
      Ivy: [{ pr: 4 }],
    };
    await db.insert(prReviews).values(
      reviewers.flatMap((row) =>
        (plan[row.displayName] ?? []).map(({ pr, substantive }) =>
          buildPrReview({
            repoId: REPO_ID,
            prNumber: pr,
            reviewerPersonId: row.id,
            state: substantive ? 'commented' : 'approved',
            submittedAt: new Date('2026-01-12T10:00:00Z'),
            inlineCommentCount: substantive ? 2 : 0,
            isSubstantive: substantive ?? false,
          }),
        ),
      ),
    );
    const { collaborators } = overviewOf(await profile(f, 'ada'));
    expect(collaborators.reviewedBy.map((p) => [p.displayName, p.prs, p.substantive])).toEqual([
      ['Quinn', 3, 0],
      ['Zoe', 2, 1],
      ['Pat', 2, 0],
      ['Abe', 1, 0],
      ['Ivy', 1, 0],
    ]);
    expect(collaborators.reviewedByTotal).toBe(7);
  });

  test('another run never leaks in: the older run has its own, separate partners', async () => {
    const f = await seedFixture();
    await addReviews(f);
    const older = await getPersonInRepo(db, {
      runId: f.otherRunId,
      personId: f.ada,
      range: 'all',
      ...SCOPE,
    });
    // In the older run Ada has stats but no PRs: nobody is a partner.
    expect(older && overviewOf(older).collaborators.reviewedBy).toEqual([]);
    expect(older && overviewOf(older).collaborators.reviews).toEqual([]);
  });
});
