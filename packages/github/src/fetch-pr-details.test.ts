import { describe, expect, test } from 'vitest';
import { fetchPrDetails } from './fetch-pr-details';
import { PR_DETAILS_QUERY } from './queries/pr-details';
import { createFakeGithubApi, fakePullRequest, fakeUser } from './testing';
import type { PrDetails } from './types';

const signal = new AbortController().signal;
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const file = (i: number) => ({ path: `src/file-${i}.ts`, additions: i, deletions: 0 });

async function collect(iterable: AsyncIterable<PrDetails[]>) {
  const pages: PrDetails[][] = [];
  for await (const page of iterable) pages.push(page);
  return pages;
}

describe('fetchPrDetails', () => {
  test('queries 20 PRs at a time', async () => {
    const prs = range(45).map((n) => fakePullRequest(n, { files: [file(n)] }));
    const api = createFakeGithubApi({
      repo: { id: 1, nodeId: 'R', owner: 'a', name: 'b' },
      pullRequests: prs,
    });
    const pages = await collect(
      fetchPrDetails(
        api,
        prs.map((pr) => pr.nodeId),
        { signal },
      ),
    );
    expect(api.callsOf('PrDetails').map((call) => (call.vars.ids as string[]).length)).toEqual([
      20, 20, 5,
    ]);
    expect(pages.map((page) => page.length)).toEqual([20, 20, 5]);
    expect(pages[2]?.[4]).toMatchObject({ nodeId: 'PR_45', number: 45, files: [file(45)] });
  });

  test('pages through more than 100 files and 100 commits', async () => {
    const ada = fakeUser(1, 'ada');
    const pr = fakePullRequest(1, {
      files: range(250).map(file),
      commits: range(130).map((i) => ({ sha: `sha-${i}`, author: ada })),
    });
    const api = createFakeGithubApi({
      repo: { id: 1, nodeId: 'R', owner: 'a', name: 'b' },
      pullRequests: [pr],
    });
    const details = (await collect(fetchPrDetails(api, ['PR_1'], { signal })))[0]?.[0];
    expect(details?.files.map((f) => f.path)).toEqual(range(250).map((i) => `src/file-${i}.ts`));
    expect(details?.commits).toHaveLength(130);
    expect(api.callsOf('PrFilesPage').map((call) => call.vars.filesAfter)).toEqual(['100', '200']);
    expect(api.callsOf('PrCommitsPage').map((call) => call.vars.commitsAfter)).toEqual(['100']);
  });

  test('keeps the git author account id and the headline, empty for authors without an account', async () => {
    const pr = fakePullRequest(1, {
      commits: [
        { sha: 'c1', author: fakeUser(1, 'ada'), messageHeadline: 'feat: add parser' },
        { sha: 'c2', author: null, messageHeadline: 'fix: typo' },
      ],
    });
    const api = createFakeGithubApi({
      repo: { id: 1, nodeId: 'R', owner: 'a', name: 'b' },
      pullRequests: [pr],
    });
    const details = (await collect(fetchPrDetails(api, ['PR_1'], { signal })))[0]?.[0];
    expect(details?.commits).toEqual([
      { sha: 'c1', authorUserIds: [1], messageHeadline: 'feat: add parser' },
      { sha: 'c2', authorUserIds: [], messageHeadline: 'fix: typo' },
    ]);
  });

  test('the batch query carries no cursor variables', async () => {
    const api = createFakeGithubApi({
      repo: { id: 1, nodeId: 'R', owner: 'a', name: 'b' },
      pullRequests: [fakePullRequest(1)],
    });
    await collect(fetchPrDetails(api, ['PR_1'], { signal }));
    expect(api.callsOf('PrDetails')[0]?.vars).toEqual({ ids: ['PR_1'] });
    expect(PR_DETAILS_QUERY).not.toMatch(/\$filesAfter|\$commitsAfter|authors/);
  });

  test('PRs GitHub no longer returns are skipped', async () => {
    const api = createFakeGithubApi({
      repo: { id: 1, nodeId: 'R', owner: 'a', name: 'b' },
      pullRequests: [fakePullRequest(1)],
    });
    const [page] = await collect(fetchPrDetails(api, ['PR_1', 'PR_DELETED'], { signal }));
    expect(page?.map((details) => details.number)).toEqual([1]);
  });

  test('no ids, no calls', async () => {
    const api = createFakeGithubApi({ repo: { id: 1, nodeId: 'R', owner: 'a', name: 'b' } });
    expect(await collect(fetchPrDetails(api, [], { signal }))).toEqual([]);
    expect(api.calls).toEqual([]);
  });
});
