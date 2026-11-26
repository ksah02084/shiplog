import { performance } from 'node:perf_hooks';
import type { StageProgress } from './types';

/** Progress is written at most once per second (ARCHITECTURE §4.3). */
export const PROGRESS_INTERVAL_MS = 1000;

export interface ProgressReporter {
  /** Writes now when the label changed or the interval passed; otherwise schedules a write. */
  report(progress: StageProgress): Promise<void>;
  /** Writes the latest throttled value, if any, so the final value is never dropped. */
  flush(): Promise<void>;
}

/**
 * Throttles progress writes. A new label is always written at once; other updates inside the
 * interval are held and written by a trailing timer (or `flush`), newest value wins.
 */
export function createProgressReporter(
  write: (progress: StageProgress) => Promise<void>,
  onError: (error: unknown) => void,
  now: () => number = () => performance.now(),
  intervalMs: number = PROGRESS_INTERVAL_MS,
): ProgressReporter {
  let lastAt = Number.NEGATIVE_INFINITY;
  let lastLabel: string | null = null;
  let pending: StageProgress | null = null;
  let timer: NodeJS.Timeout | undefined;

  async function emit(progress: StageProgress): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    pending = null;
    lastAt = now();
    lastLabel = progress.label;
    await write(progress);
  }

  return {
    async report(progress) {
      if (progress.label !== lastLabel || now() - lastAt >= intervalMs) return emit(progress);
      pending = progress;
      timer ??= setTimeout(
        () => {
          timer = undefined;
          if (pending) emit(pending).catch(onError);
        },
        Math.max(0, intervalMs - (now() - lastAt)),
      );
      timer.unref();
    },
    async flush() {
      if (pending) await emit(pending);
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
