import { describe, expect, test } from 'vitest';
import { bucketSeries, buildSparkline } from './sparkline';

describe('buildSparkline', () => {
  test('is null below two points', () => {
    expect(buildSparkline([])).toBeNull();
    expect(buildSparkline([3])).toBeNull();
  });

  test('plots on a zero baseline with the maximum at the top and the last point marked', () => {
    const geometry = buildSparkline([0, 5, 10], { width: 104, height: 24, padding: 2 });
    expect(geometry?.linePath).toBe('M2 22 L52 12 L102 2');
    expect(geometry?.areaPath).toBe('M2 22 L52 12 L102 2 L102 22 L2 22 Z');
    expect(geometry?.last).toEqual({ x: 102, y: 2 });
    expect(geometry?.max).toBe(10);
  });

  test('a series of zeros is a flat line on the baseline, not a divide by zero', () => {
    const geometry = buildSparkline([0, 0, 0], { width: 104, height: 24, padding: 2 });
    expect(geometry?.linePath).toBe('M2 22 L52 22 L102 22');
  });
});

describe('bucketSeries', () => {
  test('averages neighbours, so a long series keeps the scale of a short one', () => {
    const values = Array.from({ length: 104 }, () => 3);
    const buckets = bucketSeries(values, 52);
    expect(buckets).toHaveLength(52);
    expect(buckets.every((value) => value === 3)).toBe(true);
  });

  test('aligns buckets to the end: the newest is full, only the oldest may be short', () => {
    // Ten values in buckets of 4 from the end: [1,2] [3,4,5,6] [7,8,9,10]
    const buckets = bucketSeries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3);
    expect(buckets).toEqual([1.5, 4.5, 8.5]);
  });

  test('leaves short series alone', () => {
    expect(bucketSeries([1, 2, 3], 52)).toEqual([1, 2, 3]);
  });
});
