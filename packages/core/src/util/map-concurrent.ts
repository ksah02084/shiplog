import { AppError } from '../errors';

export interface MapConcurrentOptions {
  signal?: AbortSignal;
}

function abortError(): AppError {
  return new AppError('ABORTED', 'operation aborted');
}

/**
 * Maps `items` with at most `limit` calls of `fn` in flight, preserving order. Stops starting new
 * work after the first failure or when `signal` aborts (rejecting with `ABORTED`), and rejects only
 * once all in-flight calls have settled.
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  opts: MapConcurrentOptions = {},
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`);
  }
  const { signal } = opts;
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;

  // Workers record the first failure instead of throwing, so the call settles only after every
  // in-flight task has settled.
  async function worker(): Promise<void> {
    while (!failure) {
      if (signal?.aborted) {
        failure = { error: abortError() };
        return;
      }
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index] as T, index);
      } catch (error) {
        failure ??= { error };
      }
    }
  }

  await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
  return results;
}
