import { isoWeekStart } from './weeks';

/** Inclusive ISO week starts (Monday 00:00 UTC): `fromWeek` is the first week, `toWeek` the last. */
export interface DateRange {
  fromWeek: Date;
  toWeek: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_YEAR = 1970;
const RELATIVE_PARAMS = new Set(['12m', '6m', '90d']);
const MONTHS_RE = /^(\d{4})-(\d{2})\.\.(\d{4})-(\d{2})$/;

/** Same time of day `months` earlier, with the day clamped to the target month's length. */
function monthsBefore(date: Date, months: number): Date {
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() - months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const result = new Date(date);
  result.setUTCFullYear(year, month, Math.min(date.getUTCDate(), lastDay));
  return result;
}

/** Relative ranges end at the week of `asOf`; the start snaps to its week start. */
function relativeRange(asOf: Date, start: Date): DateRange {
  return { fromWeek: isoWeekStart(start), toWeek: isoWeekStart(asOf) };
}

/** First Monday on or after the first day of the month. */
function firstMondayOfMonth(year: number, month: number): Date {
  const first = new Date(Date.UTC(year, month, 1));
  const daysSinceMonday = (first.getUTCDay() + 6) % 7;
  return new Date(first.getTime() + ((7 - daysSinceMonday) % 7) * DAY_MS);
}

function monthRange(param: string): DateRange | null {
  const match = MONTHS_RE.exec(param);
  if (!match) return null;
  const [startYear, startMonth, endYear, endMonth] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
  ];
  const isValidMonth = (m: number) => m >= 1 && m <= 12;
  if (!isValidMonth(startMonth) || !isValidMonth(endMonth)) return null;
  if (startYear < MIN_YEAR || endYear < MIN_YEAR) return null;
  if (startYear * 12 + startMonth > endYear * 12 + endMonth) return null;

  // Date.UTC(y, m, 0) is the last day of the previous month, i.e. of 1-based `endMonth`.
  const lastDay = new Date(Date.UTC(endYear, endMonth, 0));
  return { fromWeek: firstMondayOfMonth(startYear, startMonth - 1), toWeek: isoWeekStart(lastDay) };
}

/**
 * Parses a `range` param (`all | 12m | 6m | 90d | YYYY-MM..YYYY-MM`) into whole ISO weeks
 * (DATA_MODEL §8). Returns null for `all`, a missing param, or anything invalid, so callers
 * fall back to the all-time view.
 */
export function parseRange(param: string | undefined, asOf: Date): DateRange | null {
  switch (param) {
    case '12m':
      return relativeRange(asOf, monthsBefore(asOf, 12));
    case '6m':
      return relativeRange(asOf, monthsBefore(asOf, 6));
    case '90d':
      return relativeRange(asOf, new Date(asOf.getTime() - 90 * DAY_MS));
    case undefined:
    case 'all':
      return null;
    default:
      return monthRange(param);
  }
}

/** True when `param` is a valid `range` value, so callers can canonicalize an invalid `?range`. */
export function isRangeParam(param: string): boolean {
  return param === 'all' || RELATIVE_PARAMS.has(param) || monthRange(param) !== null;
}
