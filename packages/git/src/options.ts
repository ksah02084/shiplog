/** Trailing options shared by every function that runs git. */
export interface GitOptions {
  signal: AbortSignal;
  /** Wall-clock limit for the whole command. Use for short commands, clone and fetch. */
  timeoutMs?: number;
  /**
   * Limit on silence while waiting for git's next output. It re-arms on every chunk and is paused
   * while the consumer is busy, so slow consumers (e.g. DB writes) never trigger it. Use for long
   * streams. When set without `timeoutMs`, there is no wall-clock limit.
   */
  idleTimeoutMs?: number;
}

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 60_000;

/** Long streams default to an idle timeout unless the caller chose a limit explicitly. */
export function streamOptions<T extends GitOptions>(opts: T): T {
  if (opts.timeoutMs !== undefined || opts.idleTimeoutMs !== undefined) return opts;
  return { ...opts, idleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS };
}
