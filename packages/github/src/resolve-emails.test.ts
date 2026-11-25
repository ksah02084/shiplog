import { describe, expect, test } from 'vitest';
import { buildResolveEmailsQuery } from './queries/identity';
import { createLookupLogins, createResolveEmails } from './resolve-emails';
import { createFakeGithubApi, fakeUser } from './testing';

const repo = { owner: 'acme', name: 'widgets' };
const repoData = { id: 1, nodeId: 'R', ...repo };
const opts = { signal: new AbortController().signal };
const sha = (n: number) => n.toString(16).padStart(40, '0');

describe('createResolveEmails', () => {
  const ada = fakeUser(1, 'ada', { name: 'Ada' });
  const grace = fakeUser(2, 'grace');

  test('resolves the git author of each sample commit', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      commits: [
        { sha: sha(1), author: ada },
        { sha: sha(2), author: grace },
      ],
    });
    const resolve = createResolveEmails(api, repo, opts);
    const result = await resolve([
      { groupKey: 'g1', sampleSha: sha(1) },
      { groupKey: 'g2', sampleSha: sha(2) },
    ]);
    expect(result.get('g1')).toMatchObject({ id: 1, login: 'ada', name: 'Ada', isBot: false });
    expect(result.get('g2')).toMatchObject({ id: 2, login: 'grace' });
  });

  test('asks for the git author only, so a co-author can never be returned', () => {
    const query = buildResolveEmailsQuery(2);
    expect(query).toContain('author { user {');
    expect(query).not.toContain('authors');
  });

  test('a git author without an account is an explicit null', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      commits: [{ sha: sha(1), author: null }],
    });
    const result = await createResolveEmails(
      api,
      repo,
      opts,
    )([{ groupKey: 'g', sampleSha: sha(1) }]);
    expect(result.has('g')).toBe(true);
    expect(result.get('g')).toBeNull();
  });

  test('an unknown commit stays unchecked, as does a malformed sha', async () => {
    const api = createFakeGithubApi({ repo: repoData, commits: [{ sha: sha(1), author: ada }] });
    const resolve = createResolveEmails(api, repo, opts);
    const result = await resolve([
      { groupKey: 'known', sampleSha: sha(1) },
      { groupKey: 'unknown', sampleSha: sha(2) },
      { groupKey: 'malformed', sampleSha: 'not-a-sha' },
    ]);
    expect(result.get('known')?.id).toBe(1);
    expect(result.has('unknown')).toBe(false);
    expect(result.has('malformed')).toBe(false);
    expect(api.callsOf('ResolveEmails')).toHaveLength(1);
  });

  test('bots and deleted users', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      commits: [
        { sha: sha(1), author: fakeUser(3, 'renovate') },
        { sha: sha(2), author: fakeUser(10137, 'ghost') },
      ],
    });
    const resolve = createResolveEmails(api, repo, opts);
    const result = await resolve([
      { groupKey: 'bot', sampleSha: sha(1) },
      { groupKey: 'ghost', sampleSha: sha(2) },
    ]);
    expect(result.get('bot')?.isBot).toBe(true);
    expect(result.get('ghost')).toBeNull();
  });

  test('batches of 50 per query', async () => {
    const commits = Array.from({ length: 120 }, (_, i) => ({ sha: sha(i + 1), author: ada }));
    const api = createFakeGithubApi({ repo: repoData, commits });
    const samples = commits.map((commit, i) => ({ groupKey: `g${i}`, sampleSha: commit.sha }));
    const result = await createResolveEmails(api, repo, opts)(samples);
    expect(result.size).toBe(120);
    const sizes = api
      .callsOf('ResolveEmails')
      .map((call) => Object.keys(call.vars).filter((key) => /^o\d+$/.test(key)).length);
    expect(sizes).toEqual([50, 50, 20]);
  });

  test('no samples, no calls', async () => {
    const api = createFakeGithubApi({ repo: repoData });
    expect((await createResolveEmails(api, repo, opts)([])).size).toBe(0);
    expect(api.calls).toEqual([]);
  });

  test('an unknown repository is REPO_NOT_FOUND', async () => {
    const api = createFakeGithubApi({ repo: repoData });
    const resolve = createResolveEmails(api, { owner: 'acme', name: 'gone' }, opts);
    await expect(resolve([{ groupKey: 'g', sampleSha: sha(1) }])).rejects.toMatchObject({
      code: 'REPO_NOT_FOUND',
    });
  });
});

describe('createLookupLogins', () => {
  test('maps found accounts and returns explicit null for the rest', async () => {
    const api = createFakeGithubApi({
      repo: repoData,
      users: [
        fakeUser(1, 'ada'),
        fakeUser(10137, 'ghost'),
        fakeUser(4, 'renovate', { type: 'Bot' }),
      ],
    });
    const result = await createLookupLogins(api, opts)(['ada', 'nobody', 'ghost', 'renovate']);
    expect(result.get('ada')).toMatchObject({ id: 1, isBot: false });
    expect(result.get('nobody')).toBeNull();
    expect(result.get('ghost')).toBeNull();
    expect(result.get('renovate')?.isBot).toBe(true);
  });

  test('[bot] logins return null without being queried', async () => {
    const api = createFakeGithubApi({ repo: repoData, users: [fakeUser(1, 'ada')] });
    const result = await createLookupLogins(api, opts)(['dependabot[bot]', 'Renovate[BOT]', 'ada']);
    expect(result.get('dependabot[bot]')).toBeNull();
    expect(result.get('Renovate[BOT]')).toBeNull();
    expect(result.get('ada')?.id).toBe(1);
    const queried = api.callsOf('LookupLogins').flatMap((call) => Object.values(call.vars));
    expect(queried).toEqual(['ada']);
  });

  test('only bot logins means no query at all', async () => {
    const api = createFakeGithubApi({ repo: repoData });
    await createLookupLogins(api, opts)(['x[bot]']);
    expect(api.calls).toEqual([]);
  });

  test('keys are the requested logins, matched case-insensitively', async () => {
    const api = createFakeGithubApi({ repo: repoData, users: [fakeUser(1, 'Ada')] });
    const result = await createLookupLogins(api, opts)(['ada']);
    expect([...result.keys()]).toEqual(['ada']);
    expect(result.get('ada')?.login).toBe('Ada');
  });

  test('batches of 50 per query, duplicates collapsed', async () => {
    const users = Array.from({ length: 130 }, (_, i) => fakeUser(i + 1, `user-${i}`));
    const api = createFakeGithubApi({ repo: repoData, users });
    const logins = [...users.map((user) => user.login), 'user-0'];
    const result = await createLookupLogins(api, opts)(logins);
    expect(result.size).toBe(130);
    const sizes = api.callsOf('LookupLogins').map((call) => Object.keys(call.vars).length);
    expect(sizes).toEqual([50, 50, 30]);
  });
});
