import { type SQL, sql } from 'drizzle-orm';
import type { runPersonStats } from '../schema';
import { type RangeWeeks, rangeInstants } from './range';
import type { RunInfo } from './run-info';

/** What every part of the person profile reads: one run, one person and the range's weeks. */
export interface PersonScope {
  run: RunInfo & { repoId: number };
  personId: number;
  /** The snapped weeks of the range; null for `all`. */
  weeks: RangeWeeks | null;
  /** The person's all-time row of the run: the source of the `all` figures. */
  stats: typeof runPersonStats.$inferSelect;
}

/** Milliseconds since the epoch of a timestamp column, as a double. */
export const epochMs = (column: SQL | string): SQL =>
  sql`(extract(epoch FROM ${typeof column === 'string' ? sql.raw(column) : column}) * 1000)::float8`;

const FAR_FUTURE = new Date('9999-01-01T00:00:00Z');

/**
 * `AND <column> <= github_synced_at`: nothing ingested after the run's sync started belongs to it,
 * even when a newer, unfinished run touched the same pull request or review (ARCHITECTURE 5).
 */
export function syncedBefore(run: Pick<RunInfo, 'githubSyncedAt'>, column: string): SQL {
  return sql`AND ${sql.raw(column)} <= ${(run.githubSyncedAt ?? FAR_FUTURE).toISOString()}::timestamptz`;
}

/** `AND <column>` inside the range's weeks as instants; empty for `all`. */
export function withinRange(weeks: RangeWeeks | null, column: string): SQL {
  if (!weeks) return sql``;
  const { from, to } = rangeInstants(weeks);
  return sql`AND ${sql.raw(column)} >= ${from.toISOString()}::timestamptz
             AND ${sql.raw(column)} < ${to.toISOString()}::timestamptz`;
}

const sumOf = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export { sumOf };
