import type { MetricUnit } from '@shiplog/core';

// All number and date formatting goes through here (CONVENTIONS 10). Locale is fixed so server
// and client render identical text.

const LOCALE = 'en-US';
const COMPACT_FROM = 10_000;

const integer = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 });
const oneDecimal = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 0 });

/** A count, with thousands separators; abbreviated (12.3K) from 10,000 up. */
export function formatNumber(value: number): string {
  return Math.abs(value) >= COMPACT_FROM ? compact.format(value) : integer.format(value);
}

/** A whole number with thousands separators, never abbreviated (progress counters). */
export function formatInteger(value: number): string {
  return integer.format(value);
}

/** A count of lines with its noun; below one line (extrapolated figures) it says so instead of "0 lines". */
export function formatLines(value: number): string {
  if (value > 0 && value < 0.5) return 'under 1 line';
  const rounded = Math.round(value);
  return `${integer.format(rounded)} ${rounded === 1 ? 'line' : 'lines'}`;
}

/**
 * Surviving lines in a table cell: whole lines with separators, and `<1` for a person who holds a
 * fraction of a line (extrapolated ownership), so a real owner never reads 0.
 */
export function formatSurvivingLines(value: number): string {
  return value > 0 && value < 0.5 ? '<1' : integer.format(value);
}

/** A ratio in [0, 1] as a whole percentage. */
export function formatPercent(ratio: number): string {
  return percent.format(ratio);
}

/**
 * A share in [0, 1]: whole percent from 10%, one decimal below, so small shares do not read 0%;
 * a non-zero share under 0.05% reads "<0.1%" instead of "0.0%".
 */
export function formatShare(ratio: number): string {
  if (ratio > 0 && ratio < 0.0005) return '<0.1%';
  if (ratio > 0 && ratio < 0.1) return `${(Math.round(ratio * 1000) / 10).toFixed(1)}%`;
  return formatPercent(ratio);
}

const dateFormat = new Intl.DateTimeFormat(LOCALE, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

/** A calendar date in UTC, for example `Mar 2, 2026`. */
export function formatDate(value: Date | string): string {
  return dateFormat.format(typeof value === 'string' ? new Date(value) : value);
}

/** A period of two dates, for example `Sep 1, 2025 – Feb 27, 2026` (an en dash with spaces). */
export function formatPeriod(first: Date | string, last: Date | string): string {
  return `${formatDate(first)} \u2013 ${formatDate(last)}`;
}

/** The clock time in UTC as `HH:MM`, for example `14:05`. */
export function formatClock(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return date.toISOString().slice(11, 16);
}

/** `1h 05m` style duration from milliseconds; seconds below a minute. */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m ${String(totalSeconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** Number plus unit text for a registry metric; `null` renders as an em dash. */
export function formatMetric(value: number | null, unit: MetricUnit): string {
  if (value === null) return '—';
  switch (unit) {
    case '%':
      return formatPercent(value);
    case 'hours':
      return `${oneDecimal.format(value)} h`;
    case 'days':
      return `${formatNumber(value)} d`;
    case 'weeks':
      return `${formatNumber(value)} wk`;
    case 'date':
      return formatDate(new Date(value));
    default:
      return formatNumber(value);
  }
}

const weightFormat = new Intl.NumberFormat(LOCALE, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** An issue's engagement weight (METRICS 4.4, between 1 and 5): always one decimal. */
export function formatWeight(value: number): string {
  return weightFormat.format(value);
}

/** The exact (unabbreviated) value, for tooltips. */
export function formatExact(value: number | null): string {
  return value === null
    ? 'No value'
    : new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 }).format(value);
}

const monthFormat = new Intl.DateTimeFormat(LOCALE, {
  year: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

const RELATIVE_RANGE_LABELS: Record<string, string> = {
  all: 'All time',
  '12m': 'Last 12 months',
  '6m': 'Last 6 months',
  '90d': 'Last 90 days',
};

/** Human label of a `range` param: `Last 90 days`, or `Jan 2026 – Mar 2026` for months. */
export function formatRangeLabel(param: string): string {
  // Own keys only: a param such as `constructor` must not find an inherited member.
  if (Object.hasOwn(RELATIVE_RANGE_LABELS, param)) return RELATIVE_RANGE_LABELS[param] as string;
  const [from, to] = param.split('..');
  if (!from || !to) return param;
  const month = (value: string) => monthFormat.format(new Date(`${value}-01T00:00:00Z`));
  return `${month(from)} – ${month(to)}`;
}

/** The first 7 characters of a commit sha. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** `Dec 1, 2025 to Mar 2, 2026` for two week Mondays (`YYYY-MM-DD`). */
export function formatWeekRange(fromWeek: string, toWeek: string): string {
  return `${formatDate(`${fromWeek}T00:00:00Z`)} to ${formatDate(`${toWeek}T00:00:00Z`)}`;
}
