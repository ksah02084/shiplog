const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/** Monday 00:00 UTC of the ISO week containing `date`. */
export function isoWeekStart(date: Date): Date {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const daysSinceMonday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - daysSinceMonday * DAY_MS);
}

/**
 * Number of ISO weeks spanned from the week of `from` to the week of `to`, inclusive
 * (the denominator of `active_week_ratio`, METRICS §6.2). Always at least 1 when `to >= from`.
 */
export function weeksBetween(from: Date, to: Date): number {
  return Math.round((isoWeekStart(to).getTime() - isoWeekStart(from).getTime()) / WEEK_MS) + 1;
}

// 1970-01-01 was a Thursday, so the Monday that starts the week of epoch 0 is 3 days earlier.
const EPOCH_WEEK_OFFSET_MS = 3 * DAY_MS;

/** `isoWeekStart` on epoch milliseconds, without allocating a `Date`. */
export function isoWeekStartMs(ms: number): number {
  return Math.floor((ms + EPOCH_WEEK_OFFSET_MS) / WEEK_MS) * WEEK_MS - EPOCH_WEEK_OFFSET_MS;
}

/** `YYYY-MM-DD` of a week start (the `week` columns of the rollup tables). */
export function weekKey(weekStartMs: number): string {
  return new Date(weekStartMs).toISOString().slice(0, 10);
}
