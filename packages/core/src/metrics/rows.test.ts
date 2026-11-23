import { describe, expect, test } from 'vitest';
import type { PersonCommitStats } from './commit-aggregate';
import { buildPersonStatsRows, MIN_RATE_LINES } from './person-rows';
import { emptyKindCounts, type PrTotals } from './pr-activity';
import { buildRepoStatsRow } from './repo-rows';
import { createActivityTracker } from './tenure';

const DAY = 24 * 60 * 60 * 1000;
const T = Date.UTC(2026, 0, 5, 12);

const commitStats = (over: Partial<PersonCommitStats> = {}): PersonCommitStats => ({
  linesAddedEffective: 100,
  linesDeletedEffective: 20,
  linesAddedRaw: 150,
  linesDeletedRaw: 30,
  linesExcluded: { generated: 50, vendored: 0, lockfile: 0, binary: 0, sweep: 0, outlier: 10 },
  linesByClass: { source: 80, test: 10, docs: 5, config: 5 },
  linesAddedOwnership: 90,
  commits: 4,
  churnLinesSelf: 10,
  churnLinesOthers: 5,
  commitsReverted: 1,
  filesTouched: 6,
  modulesTouched: 2,
  ...over,
});

const prTotals: PrTotals = {
  prsOpened: 3,
  prsMerged: 2,
  prsByKind: { ...emptyKindCounts(), feat: 2 },
  prMedianHoursToMerge: 12,
  firstResponses: 1,
  medianFirstResponseHours: 2,
};

describe('buildPersonStatsRows', () => {
  test('maps every part into one row; ownership columns stay at their defaults', () => {
    const activity = createActivityTracker();
    activity.record(1, T);
    activity.record(1, T + 2 * DAY);
    const [row] = buildPersonStatsRows({
      activity,
      isBot: () => false,
      commits: new Map([[1, commitStats()]]),
      prs: new Map([[1, prTotals]]),
      reviews: new Map([
        [
          1,
          {
            reviewsSubstantive: 2,
            reviewsApprovalOnly: 1,
            reviewsTotal: 5,
            prsReviewed: 3,
            authorsReviewed: 2,
          },
        ],
      ]),
      issues: new Map([[1, { issuesClosed: 2, issuesClosedWeighted: 3.5 }]]),
    });
    expect(row).toMatchObject({
      personId: 1,
      isBot: false,
      commits: 4,
      linesAddedEffective: 100,
      linesDeletedEffective: 20,
      linesAddedRaw: 150,
      linesDeletedRaw: 30,
      linesAddedOwnership: 90,
      churnLinesSelf: 10,
      churnLinesOthers: 5,
      churnRate: 0.15,
      commitsReverted: 1,
      filesTouched: 6,
      modulesTouched: 2,
      prsOpened: 3,
      prsMerged: 2,
      prMedianHoursToMerge: 12,
      issuesClosed: 2,
      issuesClosedWeighted: 3.5,
      reviewsSubstantive: 2,
      reviewsApprovalOnly: 1,
      reviewsTotal: 5,
      prsReviewed: 3,
      authorsReviewed: 2,
      firstResponses: 1,
      medianFirstResponseHours: 2,
      tenureDays: 3,
      activeWeeks: 1,
      activeWeekRatio: 1,
      survivingLines: 0,
      survivalRate: null,
      survivingShare: 0,
      modulesTopOwner: 0,
      modulesSoleKnowledge: 0,
    });
    expect(row?.prsByKind.feat).toBe(2);
    expect(row?.firstContributionAt).toEqual(new Date(T));
    expect(row?.lastContributionAt).toEqual(new Date(T + 2 * DAY));
  });

  test('churn rate needs at least 50 effective added lines', () => {
    const rows = (added: number) => {
      const activity = createActivityTracker();
      activity.record(1, T);
      return buildPersonStatsRows({
        activity,
        isBot: () => false,
        commits: new Map([[1, commitStats({ linesAddedEffective: added })]]),
        prs: new Map(),
        reviews: new Map(),
        issues: new Map(),
      });
    };
    expect(rows(MIN_RATE_LINES - 1)[0]?.churnRate).toBeNull();
    expect(rows(MIN_RATE_LINES)[0]?.churnRate).toBeCloseTo(15 / 50, 12);
    expect(rows(0)[0]?.churnRate).toBeNull();
  });

  test('a reviewer with no commits gets zeros; bots are flagged', () => {
    const activity = createActivityTracker();
    activity.record(2, T);
    activity.record(9, T);
    const rows = buildPersonStatsRows({
      activity,
      isBot: (id) => id === 9,
      commits: new Map(),
      prs: new Map(),
      reviews: new Map(),
      issues: new Map(),
    });
    expect(rows.map((r) => [r.personId, r.isBot, r.commits, r.linesAddedEffective])).toEqual([
      [2, false, 0, 0],
      [9, true, 0, 0],
    ]);
    expect(rows[0]?.linesExcluded).toEqual({
      generated: 0,
      vendored: 0,
      lockfile: 0,
      binary: 0,
      sweep: 0,
      outlier: 0,
    });
    expect(rows[0]?.linesByClass).toEqual({ source: 0, test: 0, docs: 0, config: 0 });
    expect(rows[0]?.prsByKind).toEqual(emptyKindCounts());
  });
});

describe('buildRepoStatsRow', () => {
  const activity = createActivityTracker();
  for (const id of [1, 2, 3, 9]) activity.record(id, T);
  const people = buildPersonStatsRows({
    activity,
    isBot: (id) => id === 9,
    commits: new Map([
      [1, commitStats()],
      [2, commitStats()],
    ]),
    prs: new Map(),
    reviews: new Map([
      [
        1,
        {
          reviewsSubstantive: 2,
          reviewsApprovalOnly: 0,
          reviewsTotal: 2,
          prsReviewed: 2,
          authorsReviewed: 1,
        },
      ],
      [
        9,
        {
          reviewsSubstantive: 7,
          reviewsApprovalOnly: 0,
          reviewsTotal: 7,
          prsReviewed: 7,
          authorsReviewed: 1,
        },
      ],
    ]),
    issues: new Map(),
  });
  const row = buildRepoStatsRow({
    commits: {
      commits: 8,
      linesAddedEffective: 300,
      linesDeletedEffective: 60,
      linesAddedRaw: 400,
      linesDeletedRaw: 80,
      linesExcluded: { generated: 100, vendored: 0, lockfile: 0, binary: 0, sweep: 0, outlier: 0 },
      linesByClass: { source: 240, test: 30, docs: 15, config: 15 },
      linesAddedOwnership: 270,
      firstCommitAt: T,
      lastCommitAt: T + DAY,
    },
    people,
    personKinds: new Map([
      [1, 'user'],
      [2, 'user'],
      [3, 'unlinked'],
      [9, 'bot'],
    ]),
    mergedPrs: [
      { kind: 'feat', credits: [1, 2] },
      { kind: 'chore', credits: [9] },
      { kind: 'fix', credits: [9, 3] },
    ],
    issueCredits: [
      { personId: 1, issueNumber: 7, prNumber: 1, mergedAt: T, weight: 1 },
      { personId: 2, issueNumber: 7, prNumber: 1, mergedAt: T, weight: 1 },
      { personId: 9, issueNumber: 8, prNumber: 2, mergedAt: T, weight: 1 },
    ],
    isBot: (id) => id === 9,
    ownershipLinesTotal: 500,
    modulesCount: 3,
    headFilesByClass: { source: 10 },
  });

  test('people counts leave bots out and flag them separately', () => {
    expect(row).toMatchObject({ contributors: 3, botsExcluded: 1, unlinkedPeople: 1 });
  });

  test('PR, review and issue counts leave bot-only work out', () => {
    expect(row.prsMerged).toBe(2);
    expect(row.prsByKind).toEqual({ ...emptyKindCounts(), feat: 1, fix: 1 });
    expect(row.reviewsSubstantive).toBe(2);
    expect(row.issuesClosed).toBe(1);
  });

  test('line totals and times come from the commit stream; ownership columns are zero', () => {
    expect(row).toMatchObject({
      commits: 8,
      linesAddedEffective: 300,
      linesDeletedEffective: 60,
      ownershipLinesTotal: 500,
      survivingLinesAttributed: 0,
      modulesCount: 3,
      modulesAtRisk: 0,
      firstCommitAt: new Date(T),
      lastCommitAt: new Date(T + DAY),
      headFilesByClass: { source: 10 },
    });
    expect(row.linesExcluded.generated).toBe(100);
  });

  test('no commits gives null times', () => {
    const empty = buildRepoStatsRow({
      commits: {
        commits: 0,
        linesAddedEffective: 0,
        linesDeletedEffective: 0,
        linesAddedRaw: 0,
        linesDeletedRaw: 0,
        linesExcluded: { generated: 0, vendored: 0, lockfile: 0, binary: 0, sweep: 0, outlier: 0 },
        linesByClass: { source: 0, test: 0, docs: 0, config: 0 },
        linesAddedOwnership: 0,
        firstCommitAt: null,
        lastCommitAt: null,
      },
      people: [],
      personKinds: new Map(),
      mergedPrs: [],
      issueCredits: [],
      isBot: () => false,
      ownershipLinesTotal: 0,
      modulesCount: 1,
      headFilesByClass: {},
    });
    expect(empty).toMatchObject({ contributors: 0, firstCommitAt: null, lastCommitAt: null });
  });
});
