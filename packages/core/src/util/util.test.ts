import { describe, expect, test } from 'vitest';
import { isAppError } from '../errors';
import { batched } from './batched';
import { hmacEmail, sha256Hex } from './hash';
import { mapConcurrent } from './map-concurrent';

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

async function* numbers(n: number): AsyncGenerator<number> {
  for (let i = 0; i < n; i++) yield i;
}

describe('batched', () => {
  test.each([
    [0, 3, []],
    [1, 3, [[0]]],
    [
      6,
      3,
      [
        [0, 1, 2],
        [3, 4, 5],
      ],
    ],
    [7, 3, [[0, 1, 2], [3, 4, 5], [6]]],
    [2, 1, [[0], [1]]],
  ])('%i items in batches of %i', async (n, size, expected) => {
    expect(await collect(batched(numbers(n), size))).toEqual(expected);
    expect(
      await collect(
        batched(
          Array.from({ length: n }, (_, i) => i),
          size,
        ),
      ),
    ).toEqual(expected);
  });

  test.each([0, -1, 1.5, Number.NaN])('rejects size %s', async (size) => {
    await expect(collect(batched([1], size))).rejects.toThrow(RangeError);
  });
});

describe('sha256Hex', () => {
  test('known vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
  test('hashes UTF-8', () => {
    expect(sha256Hex('é')).toHaveLength(64);
    expect(sha256Hex('é')).not.toBe(sha256Hex('e'));
  });
});

describe('hmacEmail', () => {
  test('is deterministic', () => {
    expect(hmacEmail('k', 'a@b.com')).toBe(hmacEmail('k', 'a@b.com'));
    expect(hmacEmail('k', 'a@b.com')).toMatch(/^[0-9a-f]{64}$/);
  });
  test('differs per key', () => {
    expect(hmacEmail('k1', 'a@b.com')).not.toBe(hmacEmail('k2', 'a@b.com'));
  });
  test('differs per email', () => {
    expect(hmacEmail('k', 'a@b.com')).not.toBe(hmacEmail('k', 'c@b.com'));
  });
  test('normalizes case and whitespace', () => {
    expect(hmacEmail('k', '  A@B.com ')).toBe(hmacEmail('k', 'a@b.com'));
  });
  test('does not contain the email', () => {
    expect(hmacEmail('k', 'a@b.com')).not.toContain('a@b.com');
  });
});

describe('mapConcurrent', () => {
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

  test('preserves order and passes the index', async () => {
    const result = await mapConcurrent([3, 1, 2], 2, async (n, i) => {
      await new Promise((resolve) => setTimeout(resolve, n));
      return `${i}:${n}`;
    });
    expect(result).toEqual(['0:3', '1:1', '2:2']);
  });

  test('handles empty input', async () => {
    expect(await mapConcurrent([], 3, async (x) => x)).toEqual([]);
  });

  test.each([1, 2, 5])('never exceeds limit %i', async (limit) => {
    let running = 0;
    let peak = 0;
    await mapConcurrent(
      Array.from({ length: 20 }, (_, i) => i),
      limit,
      async () => {
        running++;
        peak = Math.max(peak, running);
        await tick();
        running--;
      },
    );
    expect(peak).toBe(limit);
  });

  test('aborts when the signal fires, without starting more work', async () => {
    const controller = new AbortController();
    const started: number[] = [];
    const promise = mapConcurrent(
      Array.from({ length: 10 }, (_, i) => i),
      1,
      async (n) => {
        started.push(n);
        if (n === 2) controller.abort();
        await tick();
      },
      { signal: controller.signal },
    );
    await expect(promise).rejects.toSatisfy((e) => isAppError(e, 'ABORTED'));
    expect(started).toEqual([0, 1, 2]);
  });

  test('rejects immediately when already aborted', async () => {
    const signal = AbortSignal.abort();
    let calls = 0;
    const promise = mapConcurrent([1, 2], 2, async () => void calls++, { signal });
    await expect(promise).rejects.toSatisfy((e) => isAppError(e, 'ABORTED'));
    expect(calls).toBe(0);
  });

  test('propagates the first error and stops starting work', async () => {
    const started: number[] = [];
    const promise = mapConcurrent([0, 1, 2, 3, 4], 1, async (n) => {
      started.push(n);
      if (n === 1) throw new Error('boom');
    });
    await expect(promise).rejects.toThrow('boom');
    expect(started).toEqual([0, 1]);
  });

  test('error: siblings in flight finish before the promise rejects', async () => {
    const finished: number[] = [];
    const promise = mapConcurrent([0, 1, 2], 3, async (n) => {
      if (n === 0) throw new Error('boom');
      await new Promise((resolve) => setTimeout(resolve, 20 * n));
      finished.push(n);
    });
    await expect(promise).rejects.toThrow('boom');
    expect(finished).toEqual([1, 2]);
  });

  test('abort: siblings in flight finish before the promise rejects', async () => {
    const controller = new AbortController();
    const finished: number[] = [];
    const promise = mapConcurrent(
      [0, 1, 2, 3, 4, 5],
      3,
      async (n) => {
        if (n === 0) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          controller.abort();
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
        finished.push(n);
      },
      { signal: controller.signal },
    );
    await expect(promise).rejects.toSatisfy((e) => isAppError(e, 'ABORTED'));
    expect([...finished].sort()).toEqual([0, 1, 2]);
  });

  test.each([0, -1, 1.5])('rejects limit %s', async (limit) => {
    await expect(mapConcurrent([1], limit, async (x) => x)).rejects.toThrow(RangeError);
  });
});
