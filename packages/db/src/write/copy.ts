import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { AppError } from '@shiplog/core';
import type { Db } from '../client';

// Bulk loading through `COPY ... FROM STDIN` in the text format: no SQL text per row and no bind
// parameters, which makes loads of millions of rows several times faster than multi-row INSERTs.

const NAME_RE = /^[a-z_][a-z0-9_]*$/;
const FLUSH_CHARS = 1 << 20;

/** Escapes one field for the COPY text format: backslash, tab, newline and carriage return. */
export function escapeCopyText(text: string): string {
  if (text.includes('\0')) throw new AppError('INTERNAL', 'a NUL character cannot be stored');
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('\t', '\\t')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r');
}

/** A Postgres array literal: `{1,2}`, elements quoted (and escaped) when they are strings. */
export function arrayLiteral(values: readonly unknown[]): string {
  const items = values.map((value) => {
    if (value === null || value === undefined) return 'NULL';
    if (Array.isArray(value)) return arrayLiteral(value);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    const text = value instanceof Date ? value.toISOString() : String(value);
    return `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  });
  return `{${items.join(',')}}`;
}

/**
 * One field in the COPY text format. `null` and `undefined` become `\N`; numbers, booleans (`t` /
 * `f`) and dates (ISO) are written plainly; arrays become array literals; other objects become
 * JSON (for jsonb columns); strings are escaped.
 */
export function copyField(value: unknown): string {
  if (value === null || value === undefined) return '\\N';
  if (typeof value === 'boolean') return value ? 't' : 'f';
  if (typeof value === 'number') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return escapeCopyText(arrayLiteral(value));
  if (typeof value === 'object') return escapeCopyText(JSON.stringify(value));
  return escapeCopyText(String(value));
}

/** One COPY text line (tab separated, newline terminated). */
export function copyLine(values: readonly unknown[]): string {
  return `${values.map(copyField).join('\t')}\n`;
}

/**
 * Loads rows into `table` with `COPY`. `table` and `columns` are code constants (checked to be
 * plain identifiers); each row lists its values in `columns` order. The load is one statement, so
 * it either lands completely or not at all. Rows are formatted lazily with backpressure.
 */
export async function copyRows(
  db: Pick<Db, '$client'>,
  table: string,
  columns: readonly string[],
  rows: Iterable<readonly unknown[]>,
): Promise<void> {
  if (![table, ...columns].every((name) => NAME_RE.test(name))) {
    throw new AppError('INTERNAL', 'invalid identifier for COPY');
  }
  const query = `copy ${table} (${columns.join(', ')}) from stdin`;
  const writable = await db.$client.unsafe(query).writable();
  let buffer = '';
  try {
    for (const row of rows) {
      buffer += copyLine(row);
      if (buffer.length >= FLUSH_CHARS) {
        if (!writable.write(buffer)) await once(writable, 'drain');
        buffer = '';
      }
    }
    if (buffer.length > 0) writable.write(buffer);
    writable.end();
  } catch (error) {
    writable.destroy(error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
  await finished(writable);
}
