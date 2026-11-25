import { describe, expect, test } from 'vitest';
import issues from '../test/fixtures/issues.json';
import lookupLogins from '../test/fixtures/lookup-logins.json';
import prDetails from '../test/fixtures/pr-details.json';
import pullRequestsPage from '../test/fixtures/pull-requests-page.json';
import resolveEmails from '../test/fixtures/resolve-emails.json';
import { createGithubApi } from './client';
import { fetchIssues } from './fetch-issues';
import { fetchPrDetails } from './fetch-pr-details';
import { fetchPullRequests } from './fetch-pull-requests';
import { createGovernor } from './governor';
import { createLookupLogins, createResolveEmails } from './resolve-emails';
import { createMemoryEtagCache, createScriptedFetch, createSilentLogger } from './testing';

// The fixtures are real GitHub GraphQL responses for a small public repository, with accounts
// anonymized, replayed through the real client, so schemas are checked against actual shapes.
const FIXTURES: Record<string, unknown> = {
  PullRequestsPage: pullRequestsPage,
  PrDetails: prDetails,
  Issues: issues,
  ResolveEmails: resolveEmails,
  LookupLogins: lookupLogins,
};

const clock = { now: () => new Date('2025-01-01T00:00:00Z') };
const opts = { signal: new AbortController().signal };
const repo = { owner: 'acme', name: 'widgets' };

function recordedApi() {
  const scripted = createScriptedFetch((request) => {
    const operation = /query\s+(\w+)/.exec(request.body?.query ?? '')?.[1] ?? '';
    return { json: FIXTURES[operation] };
  });
  const api = createGithubApi(
    { token: 'fake-token', backoffUnitMs: 1 },
    {
      fetch: scripted.fetch,
      logger: createSilentLogger(),
      governor: createGovernor({ reserve: 0, clock }),
      clock,
      etagCache: createMemoryEtagCache(),
    },
  );
  return { api, requests: scripted.requests };
}

describe('recorded GitHub responses', () => {
  test('pull requests', async () => {
    const { api } = recordedApi();
    const items = [];
    for await (const page of fetchPullRequests(api, repo, null, opts)) items.push(...page);
    expect(items.map((pr) => pr.number)).toEqual([19, 16, 14, 1]);
    const reviewed = items.find((pr) => pr.number === 16);
    expect(reviewed?.reviews.length).toBeGreaterThan(0);
    expect(reviewed?.closingIssues).toEqual([{ number: 12, nodeId: 'I_synthetic3' }]);
    expect(reviewed?.author).toMatchObject({ login: 'user-a', isBot: false });
    expect(items.find((pr) => pr.number === 1)).toMatchObject({
      state: 'closed',
      mergeCommitSha: null,
    });
  });

  test('pull request details', async () => {
    const { api } = recordedApi();
    const ids = pullRequestsPage.data.repository.pullRequests.nodes.map((node) => node.id);
    const details = [];
    for await (const page of fetchPrDetails(api, ids, opts)) details.push(...page);
    expect(details.length).toBeGreaterThan(0);
    expect(details[0]?.files.length).toBeGreaterThan(0);
    expect(
      details.flatMap((pr) => pr.commits).every((commit) => /^[0-9a-f]{40}$/.test(commit.sha)),
    ).toBe(true);
    expect(details.flatMap((pr) => pr.commits.flatMap((commit) => commit.authorUserIds))).toContain(
      1001,
    );
  });

  test('issues', async () => {
    const { api } = recordedApi();
    const found = [];
    for await (const page of fetchIssues(api, ['I_synthetic3'], opts)) found.push(...page);
    expect(found[0]).toMatchObject({
      number: 12,
      state: 'closed',
      stateReason: 'completed',
      commentCount: 6,
    });
  });

  test('email resolution and login lookup', async () => {
    const { api } = recordedApi();
    const resolve = createResolveEmails(api, repo, opts);
    const emails = await resolve([
      { groupKey: 'a', sampleSha: 'a'.repeat(40) },
      { groupKey: 'b', sampleSha: 'b'.repeat(40) },
      { groupKey: 'c', sampleSha: 'c'.repeat(40) },
    ]);
    expect(emails.get('a')).toMatchObject({ id: 1001, login: 'user-a' });
    expect(emails.has('b')).toBe(false); // the recording has no such commit
    expect(emails.get('c')).toMatchObject({ id: 1002, login: 'user-b' });

    const lookup = createLookupLogins(api, opts);
    const logins = await lookup(['user-b', 'dependabot[bot]', 'missing', 'ghost']);
    expect(logins.get('user-b')).toMatchObject({ id: 1002 });
    expect(logins.get('dependabot[bot]')).toBeNull();
    expect(logins.get('missing')).toBeNull();
    expect(logins.get('ghost')).toBeNull();
  });

  test('details carry the git author id and headline', async () => {
    const { api } = recordedApi();
    const ids = pullRequestsPage.data.repository.pullRequests.nodes.map((node) => node.id);
    const details = [];
    for await (const page of fetchPrDetails(api, ids, opts)) details.push(...page);
    expect(details[0]?.commits[0]).toMatchObject({
      authorUserIds: [1001],
      messageHeadline: expect.stringMatching(/^Commit message \d+$/),
    });
  });
});
