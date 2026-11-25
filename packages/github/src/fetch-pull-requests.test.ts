import { isAppError } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import { fetchPullRequests } from './fetch-pull-requests';
import { createFakeGithubApi, type FakeReview, fakePullRequest, fakeUser } from './testing';
import type { PrListItem } from './types';

const repo = { owner: 'acme', name: 'widgets' };
const repoData = { id: 1, nodeId: 'R_1', ...repo };
const signal = new AbortController().signal;

async function collect(iterable: AsyncIterable<PrListItem[]>) {
  const pages: PrListItem[][] = [];
  for await (const page of iterable) pages.push(page);
  return pages;
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('fetchPullRequests', () => {
  test('pages of 25, newest update first', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      pullRequests: range(1, 60).map((n) => fakePullRequest(n)),
    });
    const pages = await collect(fetchPullRequests(api, repo, null, { signal }));
    expect(pages.map((page) => page.length)).toEqual([25, 25, 10]);
    expect(pages[0]?.[0]?.number).toBe(60);
    expect(pages.flat().map((pr) => pr.number)).toEqual(range(1, 60).reverse());
    const sizes = api.callsOf('PullRequestsPage').map((call) => call.vars.first);
    expect(sizes).toEqual([25, 25, 25]);
  });

  test('stops at the cursor overlap (since - 10 minutes)', async () => {
    const pullRequests = range(1, 60).map((n) => fakePullRequest(n));
    const api = createFakeGithubApi({ repo: repoData, pullRequests });
    const since = new Date(pullRequests[29]?.updatedAt ?? ''); // PR 30
    const pages = await collect(fetchPullRequests(api, repo, since, { signal }));
    expect(pages.flat().map((pr) => pr.number)).toEqual(range(30, 60).reverse());
    expect(api.callsOf('PullRequestsPage')).toHaveLength(2); // no third page
  });

  test('a PR updated within the 10-minute overlap is re-read, an older one is not', async () => {
    const since = new Date('2025-03-01T12:00:00Z');
    const inside = fakePullRequest(2, { updatedAt: '2025-03-01T11:51:00Z' });
    const outside = fakePullRequest(1, { updatedAt: '2025-03-01T11:49:00Z' });
    const api = createFakeGithubApi({ repo: repoData, pullRequests: [outside, inside] });
    const pages = await collect(fetchPullRequests(api, repo, since, { signal }));
    expect(pages.flat().map((pr) => pr.number)).toEqual([2]);
  });

  test('an incremental fetch with nothing new yields nothing after one call', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      pullRequests: range(1, 5).map((n) => fakePullRequest(n)),
    });
    const pages = await collect(
      fetchPullRequests(api, repo, new Date('2030-01-01T00:00:00Z'), { signal }),
    );
    expect(pages).toEqual([]);
    expect(api.callsOf('PullRequestsPage')).toHaveLength(1);
  });

  test('a PR with 120 reviews yields all 120', async () => {
    const reviews: FakeReview[] = range(1, 120).map((id) => ({
      id,
      state: 'COMMENTED',
      submittedAt: new Date(Date.UTC(2025, 0, 1, 0, id)).toISOString(),
      author: fakeUser(50 + (id % 3), `reviewer-${id % 3}`),
    }));
    const api = createFakeGithubApi({
      repo: repoData,
      pullRequests: [fakePullRequest(1, { reviews }), fakePullRequest(2)],
    });
    const [page] = await collect(fetchPullRequests(api, repo, null, { signal }));
    const pr = page?.find((item) => item.number === 1);
    expect(pr?.reviews.map((review) => review.ghId)).toEqual(range(1, 120));
    expect(api.callsOf('PullRequestReviewsPage').map((call) => call.vars)).toEqual([
      { id: 'PR_1', after: '50' },
      { id: 'PR_1', after: '100' },
    ]);
  });

  test('ghost authors, deleted reviewers, bots and organizations do not crash', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      pullRequests: [
        fakePullRequest(1, {
          author: null,
          mergedBy: fakeUser(9, 'acme-org', { type: 'Organization' }),
          reviews: [
            { id: 1, state: 'APPROVED', submittedAt: '2025-01-01T00:00:00Z', author: null },
            {
              id: 2,
              state: 'COMMENTED',
              submittedAt: '2025-01-01T01:00:00Z',
              author: fakeUser(7, 'helper', { type: 'Bot' }),
            },
            { id: 3, state: 'PENDING', submittedAt: null, author: fakeUser(8, 'draft-only') },
          ],
          comments: [{ createdAt: '2025-01-01T02:00:00Z', author: fakeUser(10137, 'ghost') }],
        }),
      ],
    });
    const [page] = await collect(fetchPullRequests(api, repo, null, { signal }));
    const pr = page?.[0];
    expect(pr?.author).toBeNull();
    expect(pr?.mergedBy).toMatchObject({ id: 9, isBot: false });
    expect(pr?.reviews.map((review) => [review.ghId, review.reviewer?.isBot ?? null])).toEqual([
      [1, null],
      [2, true],
    ]);
    expect(pr?.firstResponse).toBeNull();
  });

  test('closing issues keep same-repository references only', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      pullRequests: [
        fakePullRequest(1, {
          closingIssues: [
            { nodeId: 'I_1', number: 1 },
            { nodeId: 'I_X', number: 99, repo: 'other/repo' },
          ],
        }),
      ],
    });
    const [page] = await collect(fetchPullRequests(api, repo, null, { signal }));
    expect(page?.[0]?.closingIssues).toEqual([{ number: 1, nodeId: 'I_1' }]);
  });

  test('stops requesting when the consumer stops iterating', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      pullRequests: range(1, 80).map((n) => fakePullRequest(n)),
    });
    for await (const page of fetchPullRequests(api, repo, null, { signal })) {
      expect(page).toHaveLength(25);
      break;
    }
    expect(api.callsOf('PullRequestsPage')).toHaveLength(1);
  });

  test('a missing repository is REPO_NOT_FOUND', async () => {
    const api = createFakeGithubApi({ repo: repoData });
    const error = await collect(
      fetchPullRequests(api, { owner: 'acme', name: 'gone' }, null, { signal }),
    ).catch((e: unknown) => e);
    expect(isAppError(error, 'REPO_NOT_FOUND')).toBe(true);
  });

  describe('first response beyond the first comment page', () => {
    const ada = fakeUser(1, 'ada');
    const bot = fakeUser(7, 'helper', { type: 'Bot' });
    const minute = (n: number) => new Date(Date.UTC(2025, 0, 1, 0, n)).toISOString();
    // 60 comments by the author or a bot, then one by a human: the human is on page 2.
    const noise = range(1, 60).map((n) => ({ createdAt: minute(n), author: n % 2 ? ada : bot }));
    const human = { createdAt: minute(61), author: fakeUser(9, 'grace') };

    test('pages comments until a qualifying responder is found', async () => {
      const api = createFakeGithubApi({
        repo: repoData,
        pullRequests: [fakePullRequest(1, { author: ada, comments: [...noise, human] })],
      });
      const [page] = await collect(fetchPullRequests(api, repo, null, { signal }));
      expect(page?.[0]?.firstResponse).toEqual({
        at: new Date(human.createdAt),
        actor: expect.objectContaining({ id: 9 }),
      });
      expect(api.callsOf('PullRequestCommentsPage').map((call) => call.vars)).toEqual([
        { id: 'PR_1', after: '50' },
      ]);
    });

    test('the first five comments being the author or bots does not hide a later human', async () => {
      const api = createFakeGithubApi({
        repo: repoData,
        pullRequests: [
          fakePullRequest(1, {
            author: ada,
            comments: [
              ...noise.slice(0, 6),
              { createdAt: minute(7), author: fakeUser(9, 'grace') },
            ],
          }),
        ],
      });
      const [page] = await collect(fetchPullRequests(api, repo, null, { signal }));
      expect(page?.[0]?.firstResponse?.actor.id).toBe(9);
      expect(api.callsOf('PullRequestCommentsPage')).toEqual([]);
    });

    test('a later review does not stop paging while an earlier comment may still follow', async () => {
      const review: FakeReview = {
        id: 1,
        state: 'APPROVED',
        submittedAt: minute(100),
        author: fakeUser(8, 'linus'),
      };
      const api = createFakeGithubApi({
        repo: repoData,
        pullRequests: [
          fakePullRequest(1, { author: ada, reviews: [review], comments: [...noise, human] }),
        ],
      });
      const [page] = await collect(fetchPullRequests(api, repo, null, { signal }));
      expect(page?.[0]?.firstResponse?.actor.id).toBe(9);
    });

    test('an earlier review is final, no further comment pages are fetched', async () => {
      const review: FakeReview = {
        id: 1,
        state: 'APPROVED',
        submittedAt: minute(0),
        author: fakeUser(8, 'linus'),
      };
      const api = createFakeGithubApi({
        repo: repoData,
        pullRequests: [
          fakePullRequest(1, { author: ada, reviews: [review], comments: [...noise, human] }),
        ],
      });
      const [page] = await collect(fetchPullRequests(api, repo, null, { signal }));
      expect(page?.[0]?.firstResponse?.actor.id).toBe(8);
      expect(api.callsOf('PullRequestCommentsPage')).toEqual([]);
    });

    test('comments that run out without a responder leave no first response', async () => {
      const api = createFakeGithubApi({
        repo: repoData,
        pullRequests: [fakePullRequest(1, { author: ada, comments: noise })],
      });
      const [page] = await collect(fetchPullRequests(api, repo, null, { signal }));
      expect(page?.[0]?.firstResponse).toBeNull();
      expect(api.callsOf('PullRequestCommentsPage')).toHaveLength(1);
    });
  });
});
