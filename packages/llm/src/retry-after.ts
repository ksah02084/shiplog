/** Wait applied when a rate-limited response names no delay. */
export const DEFAULT_RETRY_AFTER_MS = 30_000;
/** Upper bound, so one odd header cannot park a run for hours. */
const MAX_RETRY_AFTER_MS = 15 * 60_000;

const clamp = (ms: number): number => Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);

/**
 * When to retry after a rate limit, from a `retry-after` header (seconds or an HTTP date) or a
 * Google `RetryInfo.retryDelay` such as `"34s"` / `"1.5s"`; a fixed default when absent or odd.
 */
export function retryAtFrom(value: string | null | undefined, now: Date): Date {
  const text = value?.trim();
  if (text) {
    const seconds = /^(\d+(?:\.\d+)?)s?$/.exec(text);
    if (seconds) return new Date(now.getTime() + clamp(Number(seconds[1]) * 1000));
    const date = Date.parse(text);
    if (!Number.isNaN(date)) return new Date(now.getTime() + clamp(date - now.getTime()));
  }
  return new Date(now.getTime() + DEFAULT_RETRY_AFTER_MS);
}
