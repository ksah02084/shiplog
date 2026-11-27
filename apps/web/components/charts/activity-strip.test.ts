import { describe, expect, test } from 'vitest';
import { buildActivityStrip, summarizeStrip } from './activity-strip';

const weeks = ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26', '2026-02-02'];

describe('buildActivityStrip', () => {
  test('one binary cell per week below the limit', () => {
    const strip = buildActivityStrip(weeks, [true, false, true, true, false]);
    expect(strip.granularity).toBe('week');
    expect(strip.cells.map((cell) => cell.level)).toEqual([4, 0, 4, 4, 0]);
    expect(strip).toMatchObject({ activeWeeks: 3, totalWeeks: 5 });
    expect(summarizeStrip(strip)).toBe('Active in 3 of 5 weeks.');
  });

  test('a long history is drawn by month with the share of active weeks as the level', () => {
    const strip = buildActivityStrip(weeks, [true, true, false, false, true], 3);
    expect(strip.granularity).toBe('month');
    expect(strip.cells).toEqual([
      { start: '2026-01-01', weeks: 4, activeWeeks: 2, level: 2 },
      { start: '2026-02-01', weeks: 1, activeWeeks: 1, level: 4 },
    ]);
    expect(strip.activeWeeks).toBe(3);
  });

  test('an empty range has no cells', () => {
    const strip = buildActivityStrip([], []);
    expect(strip.cells).toEqual([]);
    expect(summarizeStrip(strip)).toBe('No weeks in this range.');
  });

  test('a quiet month is level 0', () => {
    const strip = buildActivityStrip(weeks, [false, false, false, false, true], 3);
    expect(strip.cells[0]?.level).toBe(0);
  });
});
