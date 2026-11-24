import { isoWeekStart, parseRange, weekKey } from '@shiplog/core';

/** Inclusive ISO week Mondays (`YYYY-MM-DD`) bounding a date range (DATA_MODEL 8). */
export interface RangeWeeks {
  fromWeek: string;
  toWeek: string;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The whole ISO weeks a `range` param covers, anchored to the run's completion time so a shared
 * link shows the same numbers for the life of a run. Null for `all` and for anything invalid.
 */
export function resolveRange(param: string, anchor: Date): RangeWeeks | null {
  const range = parseRange(param, anchor);
  if (!range) return null;
  return { fromWeek: weekKey(range.fromWeek.getTime()), toWeek: weekKey(range.toWeek.getTime()) };
}

/** The Monday of the week containing `date`, as a `week` column value. */
export function weekOf(date: Date): string {
  return weekKey(isoWeekStart(date).getTime());
}

/** Every week Monday from `fromWeek` to `toWeek` inclusive; empty when the bounds are reversed. */
export function denseWeeks(fromWeek: string, toWeek: string): string[] {
  const start = Date.parse(`${fromWeek}T00:00:00Z`);
  const end = Date.parse(`${toWeek}T00:00:00Z`);
  const weeks: string[] = [];
  for (let at = start; at <= end; at += WEEK_MS) weeks.push(weekKey(at));
  return weeks;
}

/** Start (inclusive) and end (exclusive) of a week range as instants, for timestamp columns. */
export function rangeInstants(range: RangeWeeks): { from: Date; to: Date } {
  return {
    from: new Date(`${range.fromWeek}T00:00:00Z`),
    to: new Date(Date.parse(`${range.toWeek}T00:00:00Z`) + WEEK_MS),
  };
}
