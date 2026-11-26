import { describe, expect, test } from 'vitest';
import { repoDirFor, take } from './support';

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

describe('take', () => {
  test('stops the source as soon as the limit is reached', async () => {
    let pulled = 0;
    let isClosed = false;
    async function* source() {
      try {
        for (let i = 0; i < 100; i++) {
          pulled += 1;
          yield i;
        }
      } finally {
        isClosed = true;
      }
    }
    expect(await collect(take(source(), 3))).toEqual([0, 1, 2]);
    expect(pulled).toBe(3);
    expect(isClosed).toBe(true);
  });

  test('returns everything when the source is shorter, and nothing for a zero limit', async () => {
    async function* two() {
      yield 1;
      yield 2;
    }
    expect(await collect(take(two(), 5))).toEqual([1, 2]);
    expect(await collect(take(two(), 0))).toEqual([]);
  });
});

test('clones live under DATA_DIR/repos/<id>.git', () => {
  expect(repoDirFor('/data', 42)).toBe('/data/repos/42.git');
});
