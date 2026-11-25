import { describe, expect, test } from 'vitest';
import { createGithubApi } from './client';
import { createGovernor } from './governor';
import { fetchRepoMeta } from './repo-meta';
import {
  createFakeGithubApi,
  createMemoryEtagCache,
  createScriptedFetch,
  createSilentLogger,
} from './testing';

const repo = { owner: 'acme', name: 'widgets' };
const opts = { signal: new AbortController().signal };

describe('fetchRepoMeta', () => {
  test('maps the repository and reports an unchanged second fetch as notModified', async () => {
    const api = createFakeGithubApi({
      repo: { id: 7, nodeId: 'R_7', ...repo, defaultBranch: 'trunk', isPrivate: true, sizeKb: 321 },
    });
    const first = await fetchRepoMeta(api, repo, opts);
    expect(first.notModified).toBe(false);
    expect(first.meta).toMatchObject({
      id: 7,
      nodeId: 'R_7',
      owner: 'acme',
      name: 'widgets',
      defaultBranch: 'trunk',
      isPrivate: true,
      sizeKb: 321,
      pushedAt: null,
    });
    expect((await fetchRepoMeta(api, repo, opts)).notModified).toBe(true);
    expect(api.callsOf('GET /repos/{owner}/{repo}')[0]?.vars).toEqual({
      owner: 'acme',
      repo: 'widgets',
    });
  });

  test('a missing repository is REPO_NOT_FOUND (not retryable)', async () => {
    const api = createFakeGithubApi({ repo: { id: 7, nodeId: 'R_7', ...repo } });
    await expect(fetchRepoMeta(api, { owner: 'acme', name: 'gone' }, opts)).rejects.toMatchObject({
      code: 'REPO_NOT_FOUND',
      retryable: false,
    });
  });

  test('over the real client: 404 is REPO_NOT_FOUND, 304 serves the cached body', async () => {
    const body = { ...(await import('../test/fixtures/repo.json')).default };
    const scripted = createScriptedFetch((request) => {
      if (request.url.pathname === '/repos/acme/gone')
        return { status: 404, json: { message: 'Not Found' } };
      return request.headers.get('if-none-match') === '"abc"'
        ? { status: 304 }
        : { json: body, headers: { etag: '"abc"' } };
    });
    const clock = { now: () => new Date('2025-01-01T00:00:00Z') };
    const api = createGithubApi(
      { token: 'fake-token', backoffUnitMs: 1 },
      {
        fetch: scripted.fetch,
        logger: createSilentLogger(),
        governor: createGovernor({ reserve: 250, clock }),
        clock,
        etagCache: createMemoryEtagCache(),
      },
    );
    const first = await fetchRepoMeta(api, repo, opts);
    const second = await fetchRepoMeta(api, repo, opts);
    expect(first.notModified).toBe(false);
    expect(second.notModified).toBe(true);
    expect(second.meta).toEqual(first.meta);
    expect(first.meta).toMatchObject({ id: 424242, defaultBranch: 'main', isPrivate: false });
    await expect(fetchRepoMeta(api, { owner: 'acme', name: 'gone' }, opts)).rejects.toMatchObject({
      code: 'REPO_NOT_FOUND',
    });
  });
});
