import { describe, expect, test } from 'vitest';
import { fetchIssues } from './fetch-issues';
import { createFakeGithubApi, fakeIssue } from './testing';
import type { IssueRecord } from './types';

const signal = new AbortController().signal;
const repo = { id: 1, nodeId: 'R', owner: 'a', name: 'b' };

async function collect(iterable: AsyncIterable<IssueRecord[]>) {
  const out: IssueRecord[][] = [];
  for await (const page of iterable) out.push(page);
  return out;
}

describe('fetchIssues', () => {
  test('queries 50 issues at a time', async () => {
    const issues = Array.from({ length: 120 }, (_, i) => fakeIssue(i + 1));
    const api = createFakeGithubApi({ repo, issues });
    const pages = await collect(
      fetchIssues(
        api,
        issues.map((issue) => issue.nodeId),
        { signal },
      ),
    );
    expect(api.callsOf('Issues').map((call) => (call.vars.ids as string[]).length)).toEqual([
      50, 50, 20,
    ]);
    expect(pages.flat()).toHaveLength(120);
  });

  test('maps counts, labels, state reasons and deleted authors', async () => {
    const api = createFakeGithubApi({
      repo,
      issues: [
        fakeIssue(1, { labels: ['Bug'], comments: 3, reactions: 2, participants: 4, author: null }),
        fakeIssue(2, { state: 'OPEN', stateReason: null, closedAt: null }),
        fakeIssue(3, { stateReason: 'NOT_PLANNED' }),
        fakeIssue(4, { stateReason: 'DUPLICATE' }),
        fakeIssue(5, { stateReason: 'REOPENED' }),
        fakeIssue(6, { stateReason: 'SOMETHING_NEW' }),
      ],
    });
    const [page] = await collect(
      fetchIssues(api, ['I_1', 'I_2', 'I_3', 'I_4', 'I_5', 'I_6'], { signal }),
    );
    expect(page?.[0]).toMatchObject({
      number: 1,
      author: null,
      labels: ['bug'],
      commentCount: 3,
      reactionCount: 2,
      participantCount: 4,
      state: 'closed',
      stateReason: 'completed',
    });
    expect(page?.[1]).toMatchObject({ state: 'open', stateReason: null, closedAt: null });
    expect(page?.slice(2).map((issue) => issue.stateReason)).toEqual([
      'not_planned',
      'not_planned',
      'reopened',
      null,
    ]);
  });

  test('ids GitHub no longer returns are skipped', async () => {
    const api = createFakeGithubApi({ repo, issues: [fakeIssue(1)] });
    const [page] = await collect(fetchIssues(api, ['I_1', 'I_GONE'], { signal }));
    expect(page).toHaveLength(1);
  });
});
