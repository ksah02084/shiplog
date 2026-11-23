import { describe, expect, test } from 'vitest';
import type { CreditShare } from '../metrics/credits';
import { computeChurn, createChurnTracker, type LineageChange } from './churn';

const DAY = 24 * 60 * 60 * 1000;
const solo = (personId: number): CreditShare[] => [{ personId, share: 1 }];
const change = (
  key: string,
  day: number,
  additions: number,
  deletions: number,
  credits: CreditShare[],
  extraMs = 0,
): LineageChange => ({ key, at: day * DAY + extraMs, additions, deletions, credits });

describe('computeChurn', () => {
  test('lines rewritten by someone else are churn "others" of the author', () => {
    const result = computeChurn([change('f', 0, 10, 0, solo(1)), change('f', 5, 0, 4, solo(2))]);
    expect(result.get(1)).toEqual({ self: 0, others: 4 });
    expect(result.has(2)).toBe(false);
  });

  test('lines rewritten by the same person are "self"', () => {
    const result = computeChurn([change('f', 0, 10, 0, solo(1)), change('f', 1, 3, 3, solo(1))]);
    expect(result.get(1)).toEqual({ self: 3, others: 0 });
  });

  test('deletions consume the newest chunks first', () => {
    const result = computeChurn([
      change('f', 0, 5, 0, solo(1)),
      change('f', 1, 5, 0, solo(2)),
      change('f', 2, 0, 7, solo(3)),
    ]);
    expect(result.get(2)).toEqual({ self: 0, others: 5 });
    expect(result.get(1)).toEqual({ self: 0, others: 2 });
  });

  test('a partly consumed chunk keeps the rest for later deletions', () => {
    const result = computeChurn([
      change('f', 0, 10, 0, solo(1)),
      change('f', 1, 0, 4, solo(2)),
      change('f', 2, 0, 4, solo(2)),
      change('f', 3, 0, 4, solo(2)),
    ]);
    // 10 lines, only 10 can be consumed in total.
    expect(result.get(1)).toEqual({ self: 0, others: 10 });
  });

  test('the window is 21 days: exactly 21 days counts, one millisecond more does not', () => {
    const at21 = computeChurn([change('f', 0, 10, 0, solo(1)), change('f', 21, 0, 10, solo(2))]);
    expect(at21.get(1)).toEqual({ self: 0, others: 10 });
    const after = computeChurn([
      change('f', 0, 10, 0, solo(1)),
      change('f', 21, 0, 10, solo(2), 1),
    ]);
    expect(after.size).toBe(0);
  });

  test('the window length is a parameter', () => {
    const changes = [change('f', 0, 10, 0, solo(1)), change('f', 8, 0, 10, solo(2))];
    expect(computeChurn(changes, 7).size).toBe(0);
    expect(computeChurn(changes, 8).get(1)).toEqual({ self: 0, others: 10 });
  });

  test('a change deletes before it adds: its own additions are not churned', () => {
    const result = computeChurn([change('f', 0, 6, 6, solo(1))]);
    expect(result.size).toBe(0);
  });

  test('credit shares split churn between the chunk persons; self is decided per person', () => {
    const pair: CreditShare[] = [
      { personId: 1, share: 0.5 },
      { personId: 2, share: 0.5 },
    ];
    const result = computeChurn([change('f', 0, 10, 0, pair), change('f', 1, 0, 10, solo(1))]);
    expect(result.get(1)).toEqual({ self: 5, others: 0 });
    expect(result.get(2)).toEqual({ self: 0, others: 5 });
  });

  test('files are independent lineages', () => {
    const result = computeChurn([change('a', 0, 10, 0, solo(1)), change('b', 1, 0, 10, solo(2))]);
    expect(result.size).toBe(0);
  });

  test('reports each rewrite with the time of the rewritten chunk', () => {
    const events: unknown[] = [];
    const tracker = createChurnTracker((event) => events.push(event));
    tracker.apply(change('f', 3, 4, 0, solo(1)));
    tracker.apply(change('f', 4, 0, 1, solo(2)));
    expect(events).toEqual([{ personId: 1, chunkAt: 3 * DAY, self: 0, others: 1 }]);
  });

  test('expired files are dropped periodically without changing results', () => {
    const events: unknown[] = [];
    const tracker = createChurnTracker((event) => events.push(event));
    for (let i = 0; i < 49_999; i += 1) tracker.apply(change(`old${i}`, 0, 1, 0, solo(1)));
    // The 50,000th change triggers the cleanup; every earlier file is long expired by then.
    tracker.apply(change('late', 40, 5, 0, solo(1)));
    tracker.apply(change('old1', 40, 0, 1, solo(2)));
    tracker.apply(change('late', 41, 0, 2, solo(2)));
    expect(events).toEqual([{ personId: 1, chunkAt: 40 * DAY, self: 0, others: 2 }]);
  });
});
