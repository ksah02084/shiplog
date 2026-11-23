import { describe, expect, test } from 'vitest';
import { isoWeekStart, isoWeekStartMs, weekKey } from '../time';
import { createActivityTracker } from './tenure';
import { createPersonWeekly } from './weekly';

const at = (iso: string) => Date.parse(`${iso}T12:00:00.000Z`);

describe('createActivityTracker', () => {
  test('tenure spans first to last event, active weeks count distinct ISO weeks', () => {
    const tracker = createActivityTracker();
    tracker.record(1, at('2026-01-19'));
    tracker.record(1, at('2026-01-05'));
    tracker.record(1, at('2026-01-07'));
    expect(tracker.tenureOf(1)).toEqual({
      firstContributionAt: new Date(at('2026-01-05')),
      lastContributionAt: new Date(at('2026-01-19')),
      tenureDays: 15,
      activeWeeks: 2,
      activeWeekRatio: 2 / 3,
    });
  });

  test('a single event is one day, one week, ratio 1', () => {
    const tracker = createActivityTracker();
    tracker.record(2, at('2026-03-04'));
    expect(tracker.tenureOf(2)).toMatchObject({
      tenureDays: 1,
      activeWeeks: 1,
      activeWeekRatio: 1,
    });
  });

  test('sub-day spans still count the first day', () => {
    const tracker = createActivityTracker();
    tracker.record(3, Date.UTC(2026, 0, 5, 1));
    tracker.record(3, Date.UTC(2026, 0, 5, 23));
    expect(tracker.tenureOf(3)?.tenureDays).toBe(1);
  });

  test('people without events are unknown; people are listed in id order', () => {
    const tracker = createActivityTracker();
    tracker.record(5, 0);
    tracker.record(2, 0);
    expect(tracker.tenureOf(9)).toBeUndefined();
    expect(tracker.people()).toEqual([2, 5]);
  });

  test('weeks run Monday to Sunday', () => {
    const tracker = createActivityTracker();
    tracker.record(1, Date.UTC(2026, 0, 4, 23, 59)); // Sunday
    tracker.record(1, Date.UTC(2026, 0, 5, 0, 0)); // Monday
    expect(tracker.tenureOf(1)?.activeWeeks).toBe(2);
  });
});

describe('createPersonWeekly', () => {
  test('buckets by ISO week and sums', () => {
    const weekly = createPersonWeekly();
    weekly.add(1, at('2026-01-05'), 'commits', 1);
    weekly.add(1, at('2026-01-11'), 'commits', 2);
    weekly.add(1, at('2026-01-12'), 'prsOpened', 1);
    const rows = weekly.rows();
    expect(rows.map((r) => [r.week, r.commits, r.prsOpened])).toEqual([
      ['2026-01-05', 3, 0],
      ['2026-01-12', 0, 1],
    ]);
  });

  test('only weeks with a non-zero value get a row; rows are ordered by person then week', () => {
    const weekly = createPersonWeekly();
    weekly.add(2, at('2026-02-02'), 'commits', 1);
    weekly.add(1, at('2026-02-09'), 'commits', 1);
    weekly.add(1, at('2026-02-02'), 'commits', 1);
    weekly.add(1, at('2026-03-02'), 'linesAddedEffective', 0);
    expect(weekly.rows().map((r) => [r.personId, r.week])).toEqual([
      [1, '2026-02-02'],
      [1, '2026-02-09'],
      [2, '2026-02-02'],
    ]);
  });
});

describe('isoWeekStartMs', () => {
  test.each([
    ['1969-12-28T10:00:00Z'],
    ['1970-01-01T00:00:00Z'],
    ['2024-02-29T23:59:59Z'],
    ['2026-12-28T00:00:00Z'],
    ['2027-01-03T23:59:59.999Z'],
    ['2027-01-04T00:00:00Z'],
  ])('matches isoWeekStart for %s', (iso) => {
    expect(isoWeekStartMs(Date.parse(iso))).toBe(isoWeekStart(new Date(iso)).getTime());
  });

  test('weekKey formats the Monday', () => {
    expect(weekKey(isoWeekStartMs(Date.parse('2027-01-03T10:00:00Z')))).toBe('2026-12-28');
  });
});
