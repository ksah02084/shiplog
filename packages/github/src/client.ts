import { setTimeout as sleep } from 'node:timers/promises';
import { Octokit } from '@octokit/core';
import { retry } from '@octokit/plugin-retry';
import { throttling } from '@octokit/plugin-throttling';
import { AppError, type Clock, type Logger } from '@shiplog/core';
import Bottleneck from 'bottleneck';
import type { z } from 'zod';
import type { GithubApi, GraphqlOptions, RestOptions } from './api';
import { type Governor, secondaryLimitAction } from './governor';
import { badResponse, mapGithubError } from './map-error';
import { RateLimitSchema } from './queries/shared';
import type { EtagCache } from './types';

export interface GithubClientConfig {
  token: string;
  /** In-flight requests per process; keeps clear of secondary limits (ARCHITECTURE §7). */
  maxConcurrent?: number;
  /** Retries for 5xx and network failures. */
  maxRetries?: number;
  /**
   * Milliseconds per second of `retry-after` and per backoff step; also the upper bound of the
   * jitter added to a secondary-limit wait. Tests shrink it.
   */
  backoffUnitMs?: number;
}

export interface GithubClientDeps {
  fetch?: typeof fetch;
  logger: Logger;
  governor: Governor;
  clock?: Clock;
  /** Required for `rest` calls that pass an `etagKey`. */
  etagCache?: EtagCache;
}

const DEFAULTS = { maxConcurrent: 2, maxRetries: 3, backoffUnitMs: 1000 } as const;
const SYSTEM_CLOCK: Clock = { now: () => new Date() };

type Vars = Record<string, unknown>;

// GraphQL returns a null field plus a NOT_FOUND error when a nullable lookup misses (an unknown
// login, a deleted repository). The partial data is usable: the response schema decides whether
// null is acceptable.
function partialData(error: unknown): unknown {
  const { errors, data } = error as { errors?: unknown; data?: unknown };
  const isNotFoundOnly =
    Array.isArray(errors) &&
    errors.length > 0 &&
    errors.every(
      (item) => item?.type === 'NOT_FOUND' && Array.isArray(item.path) && item.path.length > 0,
    );
  return isNotFoundOnly && typeof data === 'object' && data !== null ? data : undefined;
}

// Retry and throttling waits live inside the plugins and cannot be interrupted, so an abort
// rejects the caller right away; the abandoned request then fails fast on the aborted signal.
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new AppError('ABORTED', 'github request aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Creates the `GithubApi` over Octokit with throttling (primary and secondary limits) and retry
 * (5xx, network). Every response is validated with the caller's Zod schema; failures are thrown
 * as `AppError`. The token is only ever handed to Octokit.
 *
 * Expect one client and one governor per process: the concurrency cap and the rate budget are
 * only shared between calls made through the same instances.
 */
export function createGithubApi(cfg: GithubClientConfig, deps: GithubClientDeps): GithubApi {
  const { governor, logger, etagCache } = deps;
  const clock = deps.clock ?? SYSTEM_CLOCK;
  const unit = cfg.backoffUnitMs ?? DEFAULTS.backoffUnitMs;
  const baseFetch =
    deps.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

  // Aborts end secondary-limit waits too.
  const jitter = (signal?: AbortSignal) =>
    sleep(Math.random() * unit, undefined, signal ? { signal } : undefined);

  const instrumentedFetch: typeof fetch = async (input, init) => {
    const response = await baseFetch(input, init);
    governor.observeHeaders(response.headers);
    return response;
  };

  // Plugin default groups are shared process-wide and space GraphQL calls 1 s apart; one limiter
  // per client caps concurrency instead. The plugin reads `global` although its types omit it.
  const limiters = {
    global: new Bottleneck.Group({ maxConcurrent: cfg.maxConcurrent ?? DEFAULTS.maxConcurrent }),
    write: new Bottleneck.Group({}),
  };

  const ThrottledOctokit = Octokit.plugin(throttling, retry);
  const octokit = new ThrottledOctokit({
    auth: cfg.token,
    userAgent: 'shiplog',
    request: { fetch: instrumentedFetch },
    retry: {
      retries: cfg.maxRetries ?? DEFAULTS.maxRetries,
      retryAfterBaseValue: unit,
      // 429 is a rate limit: the throttling plugin decides, the plugin's default would retry it.
      doNotRetry: [400, 401, 403, 404, 410, 422, 429, 451],
    },
    throttle: {
      retryAfterBaseValue: unit,
      ...limiters,
      onRateLimit: (retryAfter: number, options: { method: string; url: string }) => {
        // Never wait out an hourly budget: the error carries `retryAt` and the job is delayed.
        logger.warn({ retryAfterSeconds: retryAfter, route: options.url }, 'github rate limit hit');
        return false;
      },
      onSecondaryRateLimit: async (
        retryAfter: number,
        options: { method: string; url: string; request?: { signal?: AbortSignal | null } },
        _octokit: unknown,
        retryCount: number,
      ) => {
        if (secondaryLimitAction(retryAfter, retryCount) === 'delay') return false;
        logger.warn(
          { retryAfterSeconds: retryAfter, route: options.url },
          'github secondary limit, waiting once',
        );
        await jitter(options.request?.signal ?? undefined);
        return true;
      },
    },
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn: (message: string) => logger.warn(String(message)),
      error: (message: string) => logger.error(String(message)),
    },
  });

  // plugin-retry waits (retryAfter x unit) before retrying a 5xx; jitter that wait by +-50%. It is
  // only computed for failed attempts, and the plugin does not wait after the last one.
  const { retryRequest } = octokit.retry;
  octokit.retry.retryRequest = (error, retries, retryAfter) =>
    retryRequest(error, retries, Math.max(1, Math.round(retryAfter * (0.5 + Math.random()))));

  function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new AppError('ABORTED', 'github request aborted');
  }

  function validate<T>(schema: z.ZodType<T>, raw: unknown, what: string): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw badResponse(what, parsed.error);
    return parsed.data;
  }

  async function graphql<T>(
    query: string,
    vars: Vars,
    schema: z.ZodType<T>,
    opts: GraphqlOptions = {},
  ): Promise<T> {
    throwIfAborted(opts.signal);
    governor.check('graphql', opts.estimatedCost ?? 1);
    const operation = /^\s*query\s+(\w+)/.exec(query)?.[1] ?? 'query';
    let raw: unknown;
    try {
      raw = await abortable(
        octokit.graphql(query, { ...vars, request: { signal: opts.signal } }),
        opts.signal,
      );
    } catch (error) {
      raw = partialData(error);
      if (raw === undefined) throw mapGithubError(error, clock.now(), opts.signal);
    }
    const rateLimit = RateLimitSchema.safeParse((raw as { rateLimit?: unknown } | null)?.rateLimit);
    if (rateLimit.success) governor.observeGraphql(rateLimit.data);
    return validate(schema, raw, `graphql ${operation}`);
  }

  async function rest<T>(
    route: string,
    params: Vars,
    schema: z.ZodType<T>,
    opts: RestOptions = {},
  ): Promise<{ data: T; notModified: boolean }> {
    throwIfAborted(opts.signal);
    if (opts.etagKey && !etagCache) {
      throw new AppError('INTERNAL', 'rest called with an etagKey but no etagCache is configured');
    }
    governor.check('core', 1);
    const cached = opts.etagKey && etagCache ? await etagCache.get(opts.etagKey) : null;
    // A cached body that no longer matches the schema (after a deploy) is refetched, not trusted.
    const usable = cached && schema.safeParse(cached.body).success ? cached : null;
    const headers = usable ? { 'if-none-match': usable.etag } : {};
    let response: { data: unknown; headers: Record<string, string | number | undefined> };
    try {
      response = await abortable(
        octokit.request(route, { ...params, headers, request: { signal: opts.signal } }),
        opts.signal,
      );
    } catch (error) {
      if ((error as { status?: number }).status === 304 && usable) {
        return { data: validate(schema, usable.body, `rest ${route}`), notModified: true };
      }
      throw mapGithubError(error, clock.now(), opts.signal);
    }
    const data = validate(schema, response.data, `rest ${route}`);
    const etag = response.headers.etag;
    if (opts.etagKey && etagCache && typeof etag === 'string') {
      const lastModified = response.headers['last-modified'];
      await etagCache.set(opts.etagKey, {
        etag,
        lastModified: typeof lastModified === 'string' ? lastModified : null,
        body: response.data,
      });
    }
    return { data, notModified: false };
  }

  return { graphql, rest };
}
