import { describe, expect, test } from 'vitest';
import { drawableModules } from '../components/charts/areas-treemap';
import {
  countHeldModules,
  DIMENSION_ORDER,
  dimensionOrder,
  isReviewerFirst,
  nextSortDir,
  sparkValues,
  stripWeeks,
  toPersonBarsData,
  toPersonTreemapData,
} from './person-view';

describe('reviewer-first ordering', () => {
  test('needs at least twice as many substantive reviews as merged PRs, and five', () => {
    expect(isReviewerFirst({ prsMerged: 4, reviewsSubstantive: 8 })).toBe(true);
    expect(isReviewerFirst({ prsMerged: 4, reviewsSubstantive: 7 })).toBe(false);
    expect(isReviewerFirst({ prsMerged: 0, reviewsSubstantive: 4 })).toBe(false);
    expect(isReviewerFirst({ prsMerged: 0, reviewsSubstantive: 5 })).toBe(true);
  });

  test('puts collaboration first and keeps every card once', () => {
    expect(dimensionOrder(false)).toEqual([...DIMENSION_ORDER]);
    const reviewer = dimensionOrder(true);
    expect(reviewer[0]).toBe('collaboration');
    expect([...reviewer].sort()).toEqual([...DIMENSION_ORDER].sort());
    expect(reviewer.slice(1)).toEqual(DIMENSION_ORDER.filter((id) => id !== 'collaboration'));
  });
});

describe('chart adapters', () => {
  const overview = {
    weeks: ['2026-02-23', '2026-03-02'],
    weekly: { prs: [1, 2], commits: [3, 4], reviews: [5, 6], lines: [7, 8], opened: [1, 1] },
  };

  test('the activity chart is one accent series of the chosen measure', () => {
    const data = toPersonBarsData(overview, 'reviews', 'Ada <b>');
    expect(data.metric).toBe('reviews');
    expect(data.series).toEqual([
      { key: 'person', name: 'Ada <b>', slot: null, accent: true, values: [5, 6] },
    ]);
  });

  test('sparklines drop the unfinished last week', () => {
    expect(sparkValues([1, 2, 3], 2)).toEqual([1, 2]);
  });

  test('the treemap carries the person share of each module, and the names of the person', () => {
    const data = toPersonTreemapData(
      [
        { path: 'a', name: 'a', lines: 10, share: 0.5, risk: 'none' },
        { path: 'b', name: 'b', lines: 10, share: 0.004, risk: 'orphaned' },
        { path: 'c', name: 'c', lines: 10, share: 0, risk: 'none' },
      ],
      'Ada',
    );
    expect(data.modules.map((m) => m.personShare)).toEqual([0.5, 0.004, 0]);
    expect(data.modules.every((m) => m.ownerName === null)).toBe(true);
    expect(data.modules[1]?.risk).toBe('orphaned');
    expect(data.personName).toBe('Ada');
  });

  test('the held-modules count matches the tiles that are drawn and shaded', () => {
    const modules = [
      { path: 'a', name: 'a', lines: 10, share: 0.5, risk: 'none' as const },
      { path: 'b', name: 'b', lines: 0, share: 0.2, risk: 'none' as const },
      { path: 'c', name: 'c', lines: 10, share: 0, risk: 'none' as const },
    ];
    expect(countHeldModules(modules)).toEqual({ held: 1, drawn: 2 });
    const data = toPersonTreemapData(modules, 'Ada');
    expect(drawableModules(data).filter((m) => (m.personShare ?? 0) > 0)).toHaveLength(1);
  });

  test('the strip stops before the unfinished week and, all time, at the last active week', () => {
    const overview = {
      weeks: ['w1', 'w2', 'w3', 'w4', 'w5'],
      activeWeek: [true, false, true, false, true],
      sparkWeekCount: 4,
    };
    expect(stripWeeks(overview, true)).toEqual({
      weeks: ['w1', 'w2', 'w3'],
      active: [true, false, true],
    });
    expect(stripWeeks(overview, false).weeks).toEqual(['w1', 'w2', 'w3', 'w4']);
    expect(
      stripWeeks({ ...overview, activeWeek: [false, false, false, false, true] }, true),
    ).toEqual({
      weeks: [],
      active: [],
    });
  });
});

describe('nextSortDir', () => {
  const natural = (key: string) => (key === 'area' ? 'asc' : 'desc');
  test('reverses the active column and starts others in their natural direction', () => {
    expect(nextSortDir({ key: 'lines', dir: 'desc' }, 'lines', natural)).toBe('asc');
    expect(nextSortDir({ key: 'lines', dir: 'asc' }, 'lines', natural)).toBe('desc');
    expect(nextSortDir({ key: 'lines', dir: 'desc' }, 'area', natural)).toBe('asc');
  });
});
