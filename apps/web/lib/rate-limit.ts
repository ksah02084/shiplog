// Rate limiting for server actions that anyone can call (the command menu's search). In memory and
// per process: it bounds a flood, it is not a quota (with several instances each keeps its own
// counters). Two budgets apply: one per client key, and a global ceiling shared by every key, so
// a flood of invented keys (a spoofed `X-Forwarded-For`) still runs into a wall. The clock is a
// parameter so the behaviour is testable.

export type RateDecision = 'ok' | 'key_limited' | 'global_limited';

export interface RateLimiter {
  /** Records a call by `key` when it is within both budgets, and says what happened. */
  check(key: string): RateDecision;
}

export function createRateLimiter(options: {
  /** Calls allowed per window and key. */
  perKeyLimit: number;
  /** Calls allowed per window across all keys. */
  globalLimit: number;
  windowMs: number;
  now?: () => number;
  /** Keys kept at most; never below `globalLimit` (see below). */
  maxKeys?: number;
}): RateLimiter {
  const { perKeyLimit, globalLimit, windowMs } = options;
  const now = options.now ?? Date.now;
  // Every key with a live call is one of at most `globalLimit` allowed calls in the window, so
  // keeping room for that many keys means eviction can only ever remove keys whose calls have all
  // expired: a flood of new keys trips the global ceiling before it can push a live key out.
  const maxKeys = Math.max(options.maxKeys ?? 5000, globalLimit);
  const calls = new Map<string, number[]>();
  let allowedAt: number[] = [];

  function evict(at: number): void {
    if (calls.size <= maxKeys) return;
    for (const [key, times] of calls) {
      if (times.every((time) => at - time >= windowMs)) calls.delete(key);
      if (calls.size <= maxKeys) return;
    }
    // Unreachable while `maxKeys >= globalLimit`; drop the oldest rather than grow.
    const oldest = calls.keys().next().value;
    if (oldest !== undefined) calls.delete(oldest);
  }

  return {
    check(key) {
      const at = now();
      allowedAt = allowedAt.filter((time) => at - time < windowMs);
      if (allowedAt.length >= globalLimit) return 'global_limited';
      const recent = (calls.get(key) ?? []).filter((time) => at - time < windowMs);
      if (recent.length >= perKeyLimit) {
        calls.set(key, recent);
        return 'key_limited';
      }
      recent.push(at);
      allowedAt.push(at);
      // Re-insert so the Map keeps keys in order of last use.
      calls.delete(key);
      calls.set(key, recent);
      evict(at);
      return 'ok';
    },
  };
}

/** Longest key kept; an address is at most 45 characters (an IPv6 with an embedded IPv4). */
const MAX_KEY_LENGTH = 64;
/** The one key every client without a usable address shares. */
export const SHARED_KEY = 'shared';

/**
 * The client key from an `X-Forwarded-For` value: the hop `trustedHops` places left of the right
 * end. Each trusted reverse proxy appends the address it received the request from, so the
 * rightmost entries are written by proxies we trust and the first entry beyond them is the client
 * as the outermost trusted proxy saw it; anything further left is the client's own claim and is
 * never used. Without a header, with fewer hops than trusted proxies, or with a value that is not
 * an address, every client shares one key (and the global ceiling is what protects the action).
 */
export function clientKey(forwardedFor: string | null, trustedHops: number): string {
  if (!forwardedFor) return SHARED_KEY;
  const hops = forwardedFor.split(',').map((hop) => hop.trim());
  const hop = hops[hops.length - 1 - trustedHops];
  if (hop === undefined || hop.length === 0 || hop.length > MAX_KEY_LENGTH) return SHARED_KEY;
  return /^[0-9a-fA-F:.]+$/.test(hop) ? hop.toLowerCase() : SHARED_KEY;
}
