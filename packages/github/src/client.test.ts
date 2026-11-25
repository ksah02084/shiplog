import { inspect } from 'node:util';
import { type AppError, isAppError } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { createGithubApi } from './client';
import { createGovernor } from './governor';
import {
  createMemoryEtagCache,
  createScriptedFetch,
  createSilentLogger,
  type ScriptedReply,
} from './testing';

const NOW = new Date('2025-01-01T00:00:00Z');
const clock = { now: () => NOW };
const TOKEN = 'fake-token-aaaa-bbbb-cccc';
const RESET_SECONDS = Math.floor(NOW.getTime() / 1000) + 600;

const EchoSchema = z.object({
  rateLimit: z.object({ cost: z.number(), remaining: z.number(), resetAt: z.string() }),
  ok: z.boolean(),
});
const graphqlOk = (remaining = 4000): ScriptedReply => ({
  json: { data: { rateLimit: { cost: 1, remaining, resetAt: '2025-01-01T00:10:00Z' }, ok: true } },
});
const rateHeaders = (remaining: number, resource = 'graphql') => ({
  'x-ratelimit-remaining': String(remaining),
  'x-ratelimit-reset': String(RESET_SECONDS),
  'x-ratelimit-resource': resource,
});

function setup(
  reply: Parameters<typeof createScriptedFetch>[0],
  opts: { reserve?: number; backoffUnitMs?: number; etagCache?: boolean } = {},
) {
  const scripted = createScriptedFetch(reply);
  const governor = createGovernor({ reserve: opts.reserve ?? 250, clock });
  const etagCache = createMemoryEtagCache();
  const api = createGithubApi(
    { token: TOKEN, backoffUnitMs: opts.backoffUnitMs ?? 1 },
    {
      fetch: scripted.fetch,
      logger: createSilentLogger(),
      governor,
      clock,
      etagCache: opts.etagCache === false ? undefined : etagCache,
    },
  );
  return { api, governor, etagCache, requests: scripted.requests };
}

const query = 'query Echo { rateLimit { cost remaining resetAt } }';

async function failure(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!isAppError(error)) throw new Error(`expected an AppError, got ${String(error)}`);
  return error;
}

describe('graphql', () => {
  test('sends the token and validates the response', async () => {
    const { api, requests } = setup(() => graphqlOk());
    await expect(api.graphql(query, { n: 1 }, EchoSchema)).resolves.toMatchObject({ ok: true });
    expect(requests[0]?.headers.get('authorization')).toBe(`token ${TOKEN}`);
    expect(requests[0]?.body?.variables).toEqual({ n: 1 });
  });

  test('tracks rateLimit cost and remaining', async () => {
    const { api, governor } = setup(() => graphqlOk(3000));
    await api.graphql(query, {}, EchoSchema);
    expect(governor.snapshot()).toMatchObject({
      graphqlCostSpent: 1,
      lastGraphqlCost: 1,
      budgets: { graphql: { remaining: 3000 } },
    });
  });

  test('a schema mismatch is GITHUB_BAD_RESPONSE', async () => {
    const { api } = setup(() => ({ json: { data: { rateLimit: null, ok: 'yes' } } }));
    const error = await failure(api.graphql(query, {}, EchoSchema));
    expect(error.code).toBe('GITHUB_BAD_RESPONSE');
    expect(error.retryable).toBe(false);
  });

  test('NOT_FOUND on a nullable field returns the partial data', async () => {
    const { api } = setup(() => ({
      json: {
        data: { rateLimit: { cost: 1, remaining: 10, resetAt: '2025-01-01T00:10:00Z' }, ok: true },
        errors: [{ type: 'NOT_FOUND', path: ['u1'], message: 'Could not resolve to a User' }],
      },
    }));
    await expect(api.graphql(query, {}, EchoSchema)).resolves.toMatchObject({ ok: true });
  });

  test('other GraphQL errors fail the call', async () => {
    const { api } = setup(() => ({
      json: { data: null, errors: [{ type: 'MAX_NODE_LIMIT_EXCEEDED', message: 'too big' }] },
    }));
    const error = await failure(api.graphql(query, {}, EchoSchema));
    expect(error.code).toBe('GITHUB_BAD_RESPONSE');
    expect(error.details).toMatchObject({ errorTypes: ['MAX_NODE_LIMIT_EXCEEDED'] });
  });
});

describe('rate limits', () => {
  test('a budget below the reserve throws before any request, with retryAt = reset + 5 s', async () => {
    const { api, requests } = setup((_, i) =>
      i === 0 ? { ...graphqlOk(260), headers: rateHeaders(260) } : graphqlOk(),
    );
    await api.graphql(query, {}, EchoSchema);
    // 260 - 20 < 250 reserve
    const error = await failure(api.graphql(query, {}, EchoSchema, { estimatedCost: 20 }));
    expect(error.code).toBe('GITHUB_RATE_LIMITED');
    expect(error.retryable).toBe(true);
    expect(error.retryAt).toEqual(new Date((RESET_SECONDS + 5) * 1000));
    expect(requests).toHaveLength(1);
  });

  test('a cheap call still fits above the reserve', async () => {
    const { api } = setup(() => ({ ...graphqlOk(260), headers: rateHeaders(260) }));
    await api.graphql(query, {}, EchoSchema);
    await expect(api.graphql(query, {}, EchoSchema, { estimatedCost: 10 })).resolves.toBeDefined();
  });

  test('REST budgets are tracked per resource', async () => {
    const { api } = setup((request) =>
      request.url.pathname === '/graphql'
        ? graphqlOk()
        : { json: { ok: true }, headers: rateHeaders(10, 'core') },
    );
    await api.rest('GET /rate', {}, z.object({ ok: z.boolean() }));
    expect((await failure(api.rest('GET /rate', {}, z.object({ ok: z.boolean() })))).code).toBe(
      'GITHUB_RATE_LIMITED',
    );
    await expect(api.graphql(query, {}, EchoSchema)).resolves.toBeDefined();
  });

  test('an exhausted primary limit (403) is not waited out and carries retryAt', async () => {
    const { api, requests } = setup(() => ({
      status: 403,
      headers: rateHeaders(0, 'core'),
      json: { message: 'API rate limit exceeded for user ID 1.' },
    }));
    const error = await failure(api.rest('GET /rate', {}, z.object({})));
    expect(error.code).toBe('GITHUB_RATE_LIMITED');
    expect(error.retryAt).toEqual(new Date((RESET_SECONDS + 5) * 1000));
    expect(requests).toHaveLength(1);
  });

  test('a GraphQL RATE_LIMITED error (HTTP 200) is GITHUB_RATE_LIMITED', async () => {
    const { api } = setup(() => ({
      headers: rateHeaders(0),
      json: { data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] },
    }));
    const error = await failure(api.graphql(query, {}, EchoSchema));
    expect(error.code).toBe('GITHUB_RATE_LIMITED');
    expect(error.retryAt).toEqual(new Date((RESET_SECONDS + 5) * 1000));
  });

  test('a secondary limit with retry-after <= 60 s waits once and retries', async () => {
    const { api, requests } = setup((_, i) =>
      i === 0
        ? {
            status: 403,
            headers: { 'retry-after': '2' },
            json: { message: 'You have exceeded a secondary rate limit.' },
          }
        : graphqlOk(),
    );
    await expect(api.graphql(query, {}, EchoSchema)).resolves.toMatchObject({ ok: true });
    expect(requests).toHaveLength(2);
  });

  test('a second secondary limit is surfaced with retryAt', async () => {
    const { api, requests } = setup(() => ({
      status: 403,
      headers: { 'retry-after': '2' },
      json: { message: 'You have exceeded a secondary rate limit.' },
    }));
    const error = await failure(api.graphql(query, {}, EchoSchema));
    expect(error.code).toBe('GITHUB_RATE_LIMITED');
    expect(error.retryAt).toEqual(new Date(NOW.getTime() + 2000));
    expect(requests).toHaveLength(2);
  });

  test('a secondary limit with retry-after > 60 s is not waited out', async () => {
    const { api, requests } = setup(() => ({
      status: 429,
      headers: { 'retry-after': '120' },
      json: { message: 'You have exceeded a secondary rate limit.' },
    }));
    const error = await failure(api.rest('GET /x', {}, z.object({})));
    expect(error.code).toBe('GITHUB_RATE_LIMITED');
    expect(error.retryAt).toEqual(new Date(NOW.getTime() + 120_000));
    expect(requests).toHaveLength(1);
  });
});

describe('status mapping', () => {
  test.each([
    [401, 'GITHUB_AUTH', false],
    [403, 'GITHUB_AUTH', false],
    [404, 'GITHUB_NOT_FOUND', false],
    [422, 'GITHUB_BAD_RESPONSE', false],
  ] as const)('%i maps to %s', async (status, code, retryable) => {
    const { api, requests } = setup(() => ({ status, json: { message: 'Bad credentials' } }));
    const error = await failure(api.rest('GET /x', {}, z.object({})));
    expect(error.code).toBe(code);
    expect(error.retryable).toBe(retryable);
    expect(requests).toHaveLength(1);
  });

  test('5xx is retried, then succeeds', async () => {
    const { api, requests } = setup((_, i) =>
      i < 2 ? { status: 502, json: { message: 'bad gateway' } } : graphqlOk(),
    );
    await expect(api.graphql(query, {}, EchoSchema)).resolves.toMatchObject({ ok: true });
    expect(requests).toHaveLength(3);
  });

  test('persistent 5xx is GITHUB_UNAVAILABLE (retryable) after the retries', async () => {
    const { api, requests } = setup(() => ({ status: 503, json: { message: 'down' } }));
    const error = await failure(api.rest('GET /x', {}, z.object({})));
    expect(error.code).toBe('GITHUB_UNAVAILABLE');
    expect(error.retryable).toBe(true);
    expect(requests).toHaveLength(4); // first try + 3 retries
  });

  test('a network failure is GITHUB_UNAVAILABLE', async () => {
    const { api } = setup(() => new TypeError('fetch failed'));
    const error = await failure(api.graphql(query, {}, EchoSchema));
    expect(error.code).toBe('GITHUB_UNAVAILABLE');
    expect(error.retryable).toBe(true);
  });

  test('an aborted request is ABORTED', async () => {
    const { api, requests } = setup(() => graphqlOk());
    const controller = new AbortController();
    controller.abort();
    const error = await failure(api.graphql(query, {}, EchoSchema, { signal: controller.signal }));
    expect(error.code).toBe('ABORTED');
    expect(requests).toHaveLength(0);
  });

  test('a GraphQL FORBIDDEN error is GITHUB_AUTH', async () => {
    const { api } = setup(() => ({
      json: { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }] },
    }));
    const error = await failure(api.graphql(query, {}, EchoSchema));
    expect(error).toMatchObject({ code: 'GITHUB_AUTH', retryable: false });
  });

  test('an abort during a secondary-limit wait ends the call promptly', async () => {
    const { api } = setup(
      () => ({
        status: 403,
        headers: { 'retry-after': '1' },
        json: { message: 'You have exceeded a secondary rate limit.' },
      }),
      { backoffUnitMs: 400 },
    );
    const controller = new AbortController();
    const started = Date.now();
    const call = failure(api.graphql(query, {}, EchoSchema, { signal: controller.signal }));
    setTimeout(() => controller.abort(), 20);
    expect((await call).code).toBe('ABORTED');
    expect(Date.now() - started).toBeLessThan(300);
  });

  test('an abort during a retry backoff ends the call promptly', async () => {
    const { api } = setup(() => ({ status: 502, json: { message: 'bad gateway' } }), {
      backoffUnitMs: 400,
    });
    const controller = new AbortController();
    const started = Date.now();
    const call = failure(api.rest('GET /x', {}, z.object({}), { signal: controller.signal }));
    setTimeout(() => controller.abort(), 20);
    expect((await call).code).toBe('ABORTED');
    expect(Date.now() - started).toBeLessThan(300);
  });

  test('errors never contain the token', async () => {
    const { api } = setup(() => ({ status: 401, json: { message: 'Bad credentials' } }));
    const error = await failure(api.graphql(query, {}, EchoSchema));
    const printed = [
      error.message,
      JSON.stringify(error.details),
      inspect(error, { depth: 12 }),
    ].join('\n');
    expect(printed).not.toContain(TOKEN);
    expect(printed).not.toContain('aaaa-bbbb-cccc');
  });
});

describe('rest and etags', () => {
  const RepoSchema = z.object({ name: z.string() });
  const route = 'GET /repos/{owner}/{repo}';

  test('stores the etag and serves the cached body on 304', async () => {
    const { api, etagCache, requests } = setup((request) =>
      request.headers.get('if-none-match') === '"v1"'
        ? { status: 304 }
        : {
            json: { name: 'widgets' },
            headers: { etag: '"v1"', 'last-modified': 'Mon, 01 Jan 2024 00:00:00 GMT' },
          },
    );
    const opts = { etagKey: 'get /repos/acme/widgets' };
    const first = await api.rest(route, { owner: 'acme', repo: 'widgets' }, RepoSchema, opts);
    expect(first).toEqual({ data: { name: 'widgets' }, notModified: false });
    expect(etagCache.entries.get(opts.etagKey)).toMatchObject({
      etag: '"v1"',
      lastModified: 'Mon, 01 Jan 2024 00:00:00 GMT',
      body: { name: 'widgets' },
    });

    const second = await api.rest(route, { owner: 'acme', repo: 'widgets' }, RepoSchema, opts);
    expect(second).toEqual({ data: { name: 'widgets' }, notModified: true });
    expect(requests[0]?.headers.get('if-none-match')).toBeNull();
    expect(requests[1]?.headers.get('if-none-match')).toBe('"v1"');
  });

  test('a changed resource replaces the cached body', async () => {
    let version = 1;
    const { api, etagCache } = setup(() => ({
      json: { name: `v${version}` },
      headers: { etag: `"v${version}"` },
    }));
    const opts = { etagKey: 'k' };
    await api.rest(route, { owner: 'a', repo: 'b' }, RepoSchema, opts);
    version = 2;
    const result = await api.rest(route, { owner: 'a', repo: 'b' }, RepoSchema, opts);
    expect(result).toEqual({ data: { name: 'v2' }, notModified: false });
    expect(etagCache.entries.get('k')?.etag).toBe('"v2"');
  });

  test('a cached body that no longer matches the schema is refetched unconditionally', async () => {
    const { api, etagCache, requests } = setup(() => ({
      json: { name: 'fresh' },
      headers: { etag: '"v2"' },
    }));
    await etagCache.set('k', { etag: '"old"', lastModified: null, body: { renamed: true } });
    const result = await api.rest(route, { owner: 'a', repo: 'b' }, RepoSchema, { etagKey: 'k' });
    expect(result.notModified).toBe(false);
    expect(requests[0]?.headers.get('if-none-match')).toBeNull();
  });

  test('an etagKey without an etagCache is a programming error', async () => {
    const { api, requests } = setup(() => ({ json: { name: 'x' } }), { etagCache: false });
    const error = await failure(api.rest(route, {}, RepoSchema, { etagKey: 'k' }));
    expect(error.code).toBe('INTERNAL');
    expect(requests).toHaveLength(0);
  });

  test('without an etagKey no conditional header is sent', async () => {
    const { api, requests } = setup(() => ({ json: { name: 'x' }, headers: { etag: '"v1"' } }));
    await api.rest(route, { owner: 'a', repo: 'b' }, RepoSchema);
    expect(requests[0]?.headers.get('if-none-match')).toBeNull();
  });
});

describe('concurrency', () => {
  test('keeps at most two requests in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const scripted = createScriptedFetch(() => graphqlOk());
    const slowFetch: typeof fetch = async (input, init) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      try {
        return await scripted.fetch(input, init);
      } finally {
        inFlight -= 1;
      }
    };
    const api = createGithubApi(
      { token: TOKEN, backoffUnitMs: 1 },
      {
        fetch: slowFetch,
        logger: createSilentLogger(),
        governor: createGovernor({ reserve: 0, clock }),
        clock,
      },
    );
    await Promise.all(Array.from({ length: 8 }, () => api.graphql(query, {}, EchoSchema)));
    expect(peak).toBe(2);
  });
});
