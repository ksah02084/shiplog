import { describe, expect, test } from 'vitest';
import { isAppError } from '../errors';
import { parseRepoUrl } from './parse-repo-url';

const VALID: [string, string, string][] = [
  ['owner/repo', 'owner', 'repo'],
  ['  owner/repo  ', 'owner', 'repo'],
  ['https://github.com/owner/repo', 'owner', 'repo'],
  ['http://github.com/owner/repo', 'owner', 'repo'],
  ['https://www.github.com/owner/repo', 'owner', 'repo'],
  ['https://GitHub.com/owner/repo', 'owner', 'repo'],
  ['https://github.com/owner/repo.git', 'owner', 'repo'],
  ['https://github.com/owner/repo/', 'owner', 'repo'],
  ['https://github.com/owner/repo.git/', 'owner', 'repo'],
  ['https://github.com/owner/repo/tree/main/src', 'owner', 'repo'],
  ['https://github.com/owner/repo/pull/12', 'owner', 'repo'],
  ['https://github.com/owner/repo?tab=readme', 'owner', 'repo'],
  ['https://github.com/owner/repo#readme', 'owner', 'repo'],
  ['github.com/owner/repo', 'owner', 'repo'],
  ['www.github.com/owner/repo/issues?x=1', 'owner', 'repo'],
  ['git@github.com:owner/repo.git', 'owner', 'repo'],
  ['git@github.com:owner/repo', 'owner', 'repo'],
  ['git@GitHub.com:owner/repo.git', 'owner', 'repo'],
  ['GIT@GITHUB.COM:owner/repo.git', 'owner', 'repo'],
  ['ssh://git@github.com/owner/repo', 'owner', 'repo'],
  ['https://github.com/newsletter/repo', 'newsletter', 'repo'],
  ['ssh://git@github.com/owner/repo', 'owner', 'repo'],
  ['ssh://git@github.com/owner/repo.git', 'owner', 'repo'],
  ['Owner/Repo', 'Owner', 'Repo'],
  ['a/b', 'a', 'b'],
  ['my-org/my.repo_name-2', 'my-org', 'my.repo_name-2'],
  ['owner/.github', 'owner', '.github'],
  ['owner/..foo', 'owner', '..foo'],
  [`${'a'.repeat(39)}/${'r'.repeat(100)}`, 'a'.repeat(39), 'r'.repeat(100)],
];

const RESERVED = [
  'settings',
  'orgs',
  'organizations',
  'marketplace',
  'explore',
  'topics',
  'trending',
  'collections',
  'sponsors',
  'features',
  'about',
  'login',
  'join',
  'notifications',
  'new',
  'pulls',
  'issues',
  'apps',
  'users',
  'enterprise',
  'site',
];

const INVALID: string[] = [
  'https://user:pass@github.com/owner/repo',
  'https://token@github.com/owner/repo',
  'http://x-access-token:abc@github.com/owner/repo.git',
  'ssh://git:pw@github.com/owner/repo',
  'settings/repo',
  'orgs/repo',
  'Marketplace/foo',
  'https://github.com/features/actions',
  'https://github.com/sponsors/someone',
  ...RESERVED.map((owner) => `${owner}/repo`),
  '',
  '   ',
  'owner',
  'owner/',
  '/repo',
  'owner/repo/extra',
  'https://gitlab.com/owner/repo',
  'https://bitbucket.org/owner/repo',
  'https://github.com.evil.com/owner/repo',
  'https://github.com/owner',
  'https://github.com/',
  'git@gitlab.com:owner/repo.git',
  'ssh://git@gitlab.com/owner/repo',
  'ftp://github.com/owner/repo',
  'git://github.com/owner/repo',
  '-owner/repo',
  'owner-/repo',
  `${'a'.repeat(40)}/repo`,
  `owner/${'r'.repeat(101)}`,
  'own er/repo',
  'owner/re po',
  'owner/./',
  'owner/..',
  'owner/.',
  'owner/.git',
  'under_score/repo',
  'owner/repo!',
  'gitlab.com/owner/repo',
  'https://',
];

describe('parseRepoUrl', () => {
  test.each(VALID)('accepts %s', (input, owner, name) => {
    expect(parseRepoUrl(input)).toEqual({ owner, name, key: `${owner}/${name}`.toLowerCase() });
  });

  test.each(INVALID)('rejects %j with INVALID_REPO_URL', (input) => {
    let thrown: unknown;
    try {
      parseRepoUrl(input);
    } catch (error) {
      thrown = error;
    }
    expect(isAppError(thrown, 'INVALID_REPO_URL')).toBe(true);
  });

  test('key is lowercase owner/name', () => {
    expect(parseRepoUrl('https://github.com/Vercel/Next.JS').key).toBe('vercel/next.js');
  });

  test.each([
    'https://example.com/secret-input',
    'https://user:hunter2@github.com/owner/repo',
    'secret-input',
    'settings/secret-input',
  ])('error never echoes the input: %s', (input) => {
    expect.assertions(4);
    try {
      parseRepoUrl(input);
    } catch (error) {
      const { message, details } = error as { message: string; details?: unknown };
      expect(message).not.toContain(input);
      expect(message).not.toContain('hunter2');
      expect(message).not.toContain('secret-input');
      expect(JSON.stringify(details)).not.toContain('secret-input');
    }
  });
});
