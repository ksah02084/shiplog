import { sql } from 'drizzle-orm';
import { type AnyPgColumn, bigint, check, timestamp } from 'drizzle-orm/pg-core';

/** `timestamptz`, stored UTC (DATA_MODEL 0). */
export const timestamptz = () => timestamp({ withTimezone: true });

/** bigint read as a JS number: GitHub ids and internal ids stay below 2^53 (DATA_MODEL 0). */
export const bigintNumber = () => bigint({ mode: 'number' });

/** SHAs are lowercase hex of SHA-1 (40) or SHA-256 (64) length (DATA_MODEL 0). */
export function shaCheck(name: string, column: AnyPgColumn) {
  return check(name, sql`length(${column}) in (40, 64)`);
}
