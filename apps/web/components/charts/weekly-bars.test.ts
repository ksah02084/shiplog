import { describe, expect, test } from 'vitest';
import { readChartTheme } from './palette';
import {
  bucketWeeklyData,
  buildWeeklyBars,
  estimateBarWidth,
  MAX_WEEKLY_PERIODS,
  monthLabel,
  periodLabel,
  spansYears,
  summarizeWeekly,
  type WeeklyBarsData,
  weekLabel,
} from './weekly-bars';

const values: Record<string, string> = {
  '--fg': '#18181b',
  '--fg-muted': '#52525b',
  '--fg-subtle': '#71717a',
  '--border': '#e4e4e7',
  '--border-strong': '#d4d4d8',
  '--surface': '#ffffff',
  '--accent': '#256abf',
  '--series-1': '#2a78d6',
  '--series-2': '#eb6834',
  '--series-other': '#a1a1aa',
};
const theme = readChartTheme({ getPropertyValue: (name) => values[name] ?? '#000000' });
const motion = { reducedMotion: false, patterns: false };

const data: WeeklyBarsData = {
  metric: 'prs',
  weeks: ['2026-02-23', '2026-03-02'],
  series: [
    { key: '1', name: 'Ada', slot: 1, values: [2, 3] },
    { key: '2', name: 'Grace', slot: 2, values: [1, 0] },
    { key: 'others', name: 'Others', slot: null, values: [0, 4] },
  ],
};

describe('buildWeeklyBars', () => {
  test('one stacked bar series per person with its own colour and surface gaps', () => {
    const option = buildWeeklyBars(data, theme, motion);
    const series = option.series as {
      name: string;
      stack: string;
      data: number[];
      itemStyle: { color: string; borderColor: string; borderWidth: number; borderRadius: unknown };
    }[];
    expect(series.map((s) => s.name)).toEqual(['Ada', 'Grace', 'Others']);
    expect(new Set(series.map((s) => s.stack))).toEqual(new Set(['total']));
    expect(series.map((s) => s.itemStyle.color)).toEqual(['#2a78d6', '#eb6834', '#a1a1aa']);
    expect(series.every((s) => s.itemStyle.borderColor === '#ffffff')).toBe(true);
    expect(series.every((s) => s.itemStyle.borderWidth === 2)).toBe(true);
    expect(series[0]?.data).toEqual([2, 3]);
  });

  test('rounds only the free end of the topmost segment', () => {
    const option = buildWeeklyBars(data, theme, motion);
    const radii = (option.series as { itemStyle: { borderRadius: unknown } }[]).map(
      (s) => s.itemStyle.borderRadius,
    );
    expect(radii).toEqual([0, 0, [4, 4, 0, 0]]);
  });

  test('uses a single y axis, a legend only for two or more series', () => {
    const option = buildWeeklyBars(data, theme, motion);
    expect(Array.isArray(option.yAxis)).toBe(false);
    expect((option.legend as { show: boolean }).show).toBe(true);
    const single = buildWeeklyBars({ ...data, series: data.series.slice(0, 1) }, theme, motion);
    expect((single.legend as { show: boolean }).show).toBe(false);
  });

  test('turns animation off for reduced motion and decals on for patterns', () => {
    expect(buildWeeklyBars(data, theme, motion).animation).toBe(true);
    const reduced = buildWeeklyBars(data, theme, { reducedMotion: true, patterns: true });
    expect(reduced.animation).toBe(false);
    expect((reduced.aria as { decal: { show: boolean } }).decal.show).toBe(true);
  });

  test('takes every colour from the theme, never a literal', () => {
    const option = buildWeeklyBars(data, theme, motion);
    const json = JSON.stringify(option);
    expect(json).toContain('#71717a');
    expect(json).toContain('#e4e4e7');
  });
});

describe('labels', () => {
  test('week labels are short month and day', () => {
    expect(weekLabel('2026-03-02')).toBe('Mar 2');
    expect(weekLabel('2025-12-29')).toBe('Dec 29');
    expect(weekLabel('garbage')).toBe('garbage');
  });

  test('the accessible summary states metric, span and total', () => {
    expect(summarizeWeekly(data)).toBe(
      'Merged PRs per week from Feb 23 to Mar 2: 10 in total across 3 groups.',
    );
  });
});

/** `count` consecutive week Mondays from 2022-01-03, with a value of 1 each. */
function longHistory(count: number): WeeklyBarsData {
  const start = Date.UTC(2022, 0, 3);
  const weeks = Array.from({ length: count }, (_, index) =>
    new Date(start + index * 7 * 86_400_000).toISOString().slice(0, 10),
  );
  return {
    metric: 'commits',
    weeks,
    series: [
      { key: '1', name: 'Ada', slot: 1, values: weeks.map(() => 1) },
      {
        key: 'others',
        name: 'Others',
        slot: null,
        values: weeks.map((_, i) => (i % 2 === 0 ? 2 : 0)),
      },
    ],
  };
}

describe('bucketWeeklyData', () => {
  test('leaves history up to 104 weeks alone', () => {
    const data = longHistory(MAX_WEEKLY_PERIODS);
    expect(bucketWeeklyData(data)).toBe(data);
  });

  test('sums weeks into the month of their Monday beyond 104 weeks, keeping every total', () => {
    const data = longHistory(110);
    const monthly = bucketWeeklyData(data);
    expect(monthly.granularity).toBe('month');
    expect(monthly.weeks[0]).toBe('2022-01-01');
    expect(monthly.weeks.every((week) => week.endsWith('-01'))).toBe(true);
    expect(new Set(monthly.weeks).size).toBe(monthly.weeks.length);
    // January 2022 has Mondays on the 3rd, 10th, 17th, 24th and 31st: five weeks.
    expect(monthly.series[0]?.values[0]).toBe(5);
    for (const [index, series] of monthly.series.entries()) {
      const before = data.series[index]?.values.reduce((a, b) => a + b, 0);
      expect(series.values.reduce((a, b) => a + b, 0)).toBe(before);
      expect(series.values).toHaveLength(monthly.weeks.length);
    }
    expect(monthly.series.map((series) => series.name)).toEqual(['Ada', 'Others']);
  });

  test('a custom threshold works, and the table alternative reads the same data', () => {
    const data = longHistory(10);
    expect(bucketWeeklyData(data, 4).weeks).toEqual(['2022-01-01', '2022-02-01', '2022-03-01']);
  });
});

describe('period labels', () => {
  test('years appear only when the history crosses a year', () => {
    const one = { weeks: ['2026-01-05', '2026-03-02'] };
    const two = { weeks: ['2025-12-29', '2026-03-02'] };
    expect(spansYears(one)).toBe(false);
    expect(spansYears(two)).toBe(true);
    expect(periodLabel('2026-03-02', one)).toBe('Mar 2');
    expect(periodLabel('2026-03-02', two)).toBe('Mar 2, 2026');
    expect(periodLabel('2026-03-01', { ...two, granularity: 'month' })).toBe('Mar 2026');
    expect(periodLabel('2026-03-01', { ...one, granularity: 'month' })).toBe('Mar');
    expect(monthLabel('garbage', true)).toBe('garbage');
  });

  test('the accessible summary says month for monthly data', () => {
    const monthly = bucketWeeklyData(longHistory(110));
    expect(summarizeWeekly(monthly)).toMatch(/^Commits per month from Jan 2022 to /);
  });
});

describe('bar borders and the legend', () => {
  test('bars narrower than 4 px lose their surface border; wider ones keep it', () => {
    expect(estimateBarWidth(1100, 500)).toBeLessThan(4);
    expect(estimateBarWidth(1100, 26)).toBe(14);
    const border = (width: number, periods: number) => {
      const wide = { ...longHistory(periods) };
      const series = buildWeeklyBars(wide, theme, { ...motion, width }).series as {
        itemStyle: { borderWidth: number };
      }[];
      return series[0]?.itemStyle.borderWidth;
    };
    expect(border(1100, 500)).toBe(0);
    expect(border(1100, 26)).toBe(2);
    // An unmeasured chart keeps the border.
    expect(border(0, 500)).toBe(2);
  });

  test('the legend scrolls on one line and the plot starts below it', () => {
    const option = buildWeeklyBars(data, theme, motion);
    expect((option.legend as { type: string }).type).toBe('scroll');
    expect((option.grid as { top: number }).top).toBe(32);
    const single = buildWeeklyBars({ ...data, series: data.series.slice(0, 1) }, theme, motion);
    expect((single.grid as { top: number }).top).toBe(12);
  });

  test('uses outer bounds for the axis labels, not the deprecated containLabel', () => {
    const grid = buildWeeklyBars(data, theme, motion).grid as Record<string, unknown>;
    expect(grid.containLabel).toBeUndefined();
    expect(grid).toMatchObject({ outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' });
  });

  test('axis labels carry the year across years', () => {
    const across = buildWeeklyBars({ ...data, weeks: ['2025-12-29', '2026-03-02'] }, theme, motion);
    expect((across.xAxis as { data: string[] }).data).toEqual(['Dec 29, 2025', 'Mar 2, 2026']);
  });
});

describe('single-series person chart', () => {
  const single: WeeklyBarsData = {
    metric: 'reviews',
    weeks: ['2026-02-23', '2026-03-02'],
    series: [{ key: 'person', name: 'Ada', slot: null, accent: true, values: [2, 3] }],
  };

  test('draws in the accent colour, with no legend, and the summary names no groups', () => {
    const option = buildWeeklyBars(single, theme, motion);
    const [series] = option.series as { itemStyle: { color: string } }[];
    expect(series?.itemStyle.color).toBe('#256abf');
    expect((option.legend as { show: boolean }).show).toBe(false);
    expect(summarizeWeekly(single)).toBe(
      'Substantive reviews per week from Feb 23 to Mar 2: 5 in total.',
    );
  });
});
