import { describe, expect, test } from 'vitest';
import { computePrActivity, emptyKindCounts, type PrActivityInput } from './pr-activity';
import { createActivityTracker } from './tenure';
import { createPersonWeekly } from './weekly';

const H = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 0, 5, 9); // Monday

const pr = (over: Partial<PrActivityInput>): PrActivityInput => ({
  number: 1,
  authorPersonId: 1,
  kind: 'feat',
  createdAt: T0,
  mergedAt: null,
  firstResponseAt: null,
  firstResponderPersonId: null,
  ...over,
});

function run(prs: PrActivityInput[], credits: Record<number, number[]>) {
  const weekly = createPersonWeekly();
  const activity = createActivityTracker();
  const totals = computePrActivity(
    prs,
    new Map(Object.entries(credits).map(([n, ids]) => [Number(n), ids])),
    { weekly, activity },
  );
  return { totals, weekly, activity };
}

describe('computePrActivity', () => {
  test('opened counts the author in any state; merged credits the credited set with kinds', () => {
    const { totals, weekly } = run(
      [
        pr({ number: 1, kind: 'feat', mergedAt: T0 + 10 * H }),
        pr({ number: 2, kind: 'fix', mergedAt: T0 + 24 * H }),
        pr({ number: 3, kind: 'docs' }),
      ],
      { 1: [1, 2], 2: [1] },
    );
    expect(totals.get(1)).toMatchObject({
      prsOpened: 3,
      prsMerged: 2,
      prsByKind: { ...emptyKindCounts(), feat: 1, fix: 1 },
    });
    expect(totals.get(2)).toMatchObject({ prsOpened: 0, prsMerged: 1 });
    const row = weekly.rows().find((r) => r.personId === 1);
    expect(row).toMatchObject({ prsOpened: 3, prsMerged: 2, prsMergedFeat: 1, prsMergedFix: 1 });
  });

  test('time to merge is the median over the PRs the person authored, in hours', () => {
    const { totals } = run(
      [
        pr({ number: 1, mergedAt: T0 + 2 * H }),
        pr({ number: 2, mergedAt: T0 + 10 * H }),
        pr({ number: 3, mergedAt: T0 + 30 * H }),
        pr({ number: 4, mergedAt: T0 + 100 * H, authorPersonId: 2 }),
      ],
      { 1: [1], 2: [1], 3: [1], 4: [2, 1] },
    );
    expect(totals.get(1)?.prMedianHoursToMerge).toBe(10);
    expect(totals.get(2)?.prMedianHoursToMerge).toBe(100);
  });

  test('an even number of merged PRs averages the middle two', () => {
    const { totals } = run(
      [pr({ number: 1, mergedAt: T0 + 2 * H }), pr({ number: 2, mergedAt: T0 + 5 * H })],
      { 1: [1], 2: [1] },
    );
    expect(totals.get(1)?.prMedianHoursToMerge).toBe(3.5);
  });

  test('first responses count per responder with the median delay', () => {
    const { totals, weekly } = run(
      [
        pr({ number: 1, firstResponseAt: T0 + 2 * H, firstResponderPersonId: 5 }),
        pr({ number: 2, firstResponseAt: T0 + 4 * H, firstResponderPersonId: 5 }),
        pr({ number: 3, firstResponseAt: T0 + 7 * 24 * H, firstResponderPersonId: 6 }),
      ],
      {},
    );
    expect(totals.get(5)).toMatchObject({ firstResponses: 2, medianFirstResponseHours: 3 });
    expect(totals.get(6)).toMatchObject({ firstResponses: 1, medianFirstResponseHours: 168 });
    expect(weekly.rows().filter((r) => r.personId === 6)[0]?.week).toBe('2026-01-12');
  });

  test('a PR from a deleted account has no author credit but credits its co-authors', () => {
    const { totals } = run([pr({ authorPersonId: null, mergedAt: T0 + H })], { 1: [4] });
    expect([...totals.keys()]).toEqual([4]);
    expect(totals.get(4)?.prMedianHoursToMerge).toBeNull();
  });

  test('every event is a contribution event for tenure', () => {
    const { activity } = run(
      [pr({ mergedAt: T0 + 48 * H, firstResponseAt: T0 + H, firstResponderPersonId: 7 })],
      { 1: [1, 2] },
    );
    expect(activity.people()).toEqual([1, 2, 7]);
    expect(activity.tenureOf(1)?.tenureDays).toBe(3);
    expect(activity.tenureOf(7)?.tenureDays).toBe(1);
  });

  test('negative durations from clock skew count as zero hours', () => {
    const { totals } = run([pr({ mergedAt: T0 - H })], { 1: [1] });
    expect(totals.get(1)?.prMedianHoursToMerge).toBe(0);
  });
});
