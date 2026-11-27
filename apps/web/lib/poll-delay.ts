const FAST_POLL_MS = 2000;
const SLOW_POLL_MS = 5000;
const BACKOFF_AFTER_MS = 60_000;
const PAUSED_POLL_MS = 30_000;
const MIN_RESUME_POLL_MS = 500;

/**
 * Delay before the next status poll (UI 4.2). Every 2 s, backing off to 5 s after the first
 * minute. While the run is paused on a rate limit (`waitingUntilMs` in the future) nothing changes
 * until it resumes, so poll every 30 s, or at the resume time when that is sooner.
 */
export function pollDelay(
  elapsedMs: number,
  waitingUntilMs: number | null = null,
  nowMs = 0,
): number {
  const base = elapsedMs < BACKOFF_AFTER_MS ? FAST_POLL_MS : SLOW_POLL_MS;
  if (waitingUntilMs === null) return base;
  const untilResume = waitingUntilMs - nowMs;
  if (untilResume <= 0) return base;
  return Math.min(PAUSED_POLL_MS, Math.max(untilResume, MIN_RESUME_POLL_MS));
}
