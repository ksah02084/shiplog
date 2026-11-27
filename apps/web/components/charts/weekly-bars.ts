import type { BarSeriesOption } from 'echarts/charts';
import type {
  AriaComponentOption,
  GridComponentOption,
  LegendComponentOption,
  TooltipComponentOption,
} from 'echarts/components';
import type { ComposeOption } from 'echarts/core';
import { formatNumber } from '../../lib/format';
import { type ChartTheme, seriesColor } from './palette';

export type WeeklyBarsOption = ComposeOption<
  | BarSeriesOption
  | GridComponentOption
  | LegendComponentOption
  | TooltipComponentOption
  | AriaComponentOption
>;

export type WeeklyMetric = 'prs' | 'commits' | 'lines' | 'reviews';

export const WEEKLY_METRIC_LABELS: Record<WeeklyMetric, string> = {
  prs: 'Merged PRs',
  commits: 'Commits',
  lines: 'Effective lines',
  reviews: 'Substantive reviews',
};

export interface WeeklySeries {
  /** Stable key, for example the person id. */
  key: string;
  name: string;
  /** Person colour slot (1-7); `null` for the "Others" series. */
  slot: number | null;
  /** Draw the series in the accent colour (a single-series chart of one person, UI 2.4). */
  accent?: boolean;
  /** One value per entry of `weeks`. */
  values: readonly number[];
}

/** Input DTO of the weekly activity chart and its table alternative (UI 2.4). */
export interface WeeklyBarsData {
  metric: WeeklyMetric;
  /**
   * Start dates of the periods, `YYYY-MM-DD`, ascending: ISO week Mondays, or the first of each
   * month when `granularity` is `month` (see `bucketWeeklyData`).
   */
  weeks: readonly string[];
  /** Absent means weekly. */
  granularity?: 'week' | 'month';
  series: readonly WeeklySeries[];
}

export interface BuildOptions {
  /** Turn animation off (`prefers-reduced-motion`). */
  reducedMotion: boolean;
  /** Pattern fills in addition to colour (forced colours, or the user asked for patterns). */
  patterns: boolean;
  /** Pixel width of the chart; 0 or absent when unknown. Used to size bars and borders. */
  width?: number;
}

/** History longer than this many weeks is drawn by month: 500 bars are slivers and 500 table rows noise. */
export const MAX_WEEKLY_PERIODS = 104;

const BAR_MAX_WIDTH = 14;
const LEGEND_HEIGHT = 24;
const MIN_BORDERED_BAR = 4;
// Left axis labels and the right margin of the plot.
const PLOT_INSET = 56;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-03-02` to `Mar 2`. */
export function weekLabel(week: string): string {
  const [, month, day] = week.split('-');
  const name = MONTHS[Number(month) - 1];
  return name && day ? `${name} ${Number(day)}` : week;
}

/**
 * Sums weeks into months once the history spans more than `maxWeeks` weeks, so the chart and its
 * table alternative stay readable and small. A week belongs to the month of its Monday. Returns
 * the data unchanged below the threshold.
 */
export function bucketWeeklyData(
  data: WeeklyBarsData,
  maxWeeks: number = MAX_WEEKLY_PERIODS,
): WeeklyBarsData {
  if (data.weeks.length <= maxWeeks) return data;
  const months: string[] = [];
  const indexOf = new Map<string, number>();
  const bucketOf = data.weeks.map((week) => {
    const month = `${week.slice(0, 7)}-01`;
    let index = indexOf.get(month);
    if (index === undefined) {
      index = months.length;
      months.push(month);
      indexOf.set(month, index);
    }
    return index;
  });
  return {
    metric: data.metric,
    granularity: 'month',
    weeks: months,
    series: data.series.map((series) => {
      const values = new Array<number>(months.length).fill(0);
      series.values.forEach((value, position) => {
        const bucket = bucketOf[position];
        if (bucket !== undefined) values[bucket] = (values[bucket] ?? 0) + value;
      });
      return { ...series, values };
    }),
  };
}

/** `2026-03` style months read `Mar 2026`; used by labels and the table. */
export function monthLabel(period: string, withYear: boolean): string {
  const [year, month] = period.split('-');
  const name = MONTHS[Number(month) - 1];
  if (!name || !year) return period;
  return withYear ? `${name} ${year}` : name;
}

/** True when the periods cross a calendar year, so a bare `Mar 2` would be ambiguous. */
export function spansYears(data: Pick<WeeklyBarsData, 'weeks'>): boolean {
  const first = data.weeks[0]?.slice(0, 4);
  const last = data.weeks.at(-1)?.slice(0, 4);
  return first !== undefined && last !== undefined && first !== last;
}

/** Axis and table label of one period: month and day for weeks, month for months; years when ambiguous. */
export function periodLabel(
  period: string,
  data: Pick<WeeklyBarsData, 'weeks' | 'granularity'>,
): string {
  const withYear = spansYears(data);
  if (data.granularity === 'month') return monthLabel(period, withYear);
  return withYear ? `${weekLabel(period)}, ${period.slice(0, 4)}` : weekLabel(period);
}

/** Estimated pixel width of a bar: the plot split into periods, capped at 14 px. */
export function estimateBarWidth(width: number, periods: number): number {
  if (width <= 0 || periods <= 0) return BAR_MAX_WIDTH;
  return Math.min(BAR_MAX_WIDTH, Math.max(0, ((width - PLOT_INSET) / periods) * 0.7));
}

/** A short text summary for the chart's accessible name. */
export function summarizeWeekly(data: WeeklyBarsData): string {
  const total = data.series.reduce(
    (sum, series) => sum + series.values.reduce((a, b) => a + b, 0),
    0,
  );
  const first = data.weeks[0];
  const last = data.weeks.at(-1);
  const span =
    first && last ? ` from ${periodLabel(first, data)} to ${periodLabel(last, data)}` : '';
  const unit = data.granularity === 'month' ? 'month' : 'week';
  const groups = data.series.length > 1 ? ` across ${data.series.length} groups` : '';
  return `${WEEKLY_METRIC_LABELS[data.metric]} per ${unit}${span}: ${formatNumber(total)} in total${groups}.`;
}

/**
 * Weekly stacked bars (UI 2.3): thin bars separated by 2 px surface-coloured gaps, rounded data
 * ends, one y axis, recessive gridlines, a legend for two or more series. Pure: all colours come
 * from `theme`, so the same builder serves light and dark.
 */
export function buildWeeklyBars(
  data: WeeklyBarsData,
  theme: ChartTheme,
  options: BuildOptions,
): WeeklyBarsOption {
  const lastIndex = data.series.length - 1;
  // A 2 px surface gap around bars thinner than 4 px would leave nothing of the bar.
  const hasBorder = estimateBarWidth(options.width ?? 0, data.weeks.length) >= MIN_BORDERED_BAR;
  return {
    animation: !options.reducedMotion,
    aria: { enabled: true, decal: { show: options.patterns } },
    textStyle: { color: theme.fgSubtle, fontFamily: theme.fontFamily },
    grid: {
      left: 8,
      right: 8,
      // One line of legend: a scrolling legend never wraps, so it cannot reach into the plot.
      top: data.series.length > 1 ? LEGEND_HEIGHT + 8 : 12,
      bottom: 4,
      outerBoundsMode: 'same',
      outerBoundsContain: 'axisLabel',
    },
    legend: {
      type: 'scroll',
      show: data.series.length >= 2,
      top: 0,
      left: 0,
      itemWidth: 8,
      itemHeight: 8,
      icon: 'roundRect',
      textStyle: { color: theme.fgMuted, fontFamily: theme.fontFamily },
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.border,
      textStyle: { color: theme.fg, fontFamily: theme.fontFamily },
    },
    xAxis: {
      type: 'category',
      data: data.weeks.map((period) => periodLabel(period, data)),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.borderStrong } },
      axisLabel: { color: theme.fgSubtle },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      axisLabel: { color: theme.fgSubtle },
      splitLine: { lineStyle: { color: theme.border } },
    },
    series: data.series.map(
      (series, index): BarSeriesOption => ({
        type: 'bar',
        name: series.name,
        stack: 'total',
        barMaxWidth: 14,
        data: [...series.values],
        itemStyle: {
          color: series.accent ? theme.accent : seriesColor(theme, series.slot),
          borderColor: theme.surface,
          borderWidth: hasBorder ? 2 : 0,
          // Only the topmost segment has a free end to round.
          borderRadius: index === lastIndex ? [4, 4, 0, 0] : 0,
        },
      }),
    ),
  };
}
