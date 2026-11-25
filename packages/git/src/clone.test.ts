import { AppError, isAppError } from '@shiplog/core';
import { describe, expect, it } from 'vitest';
import {
  assertGitVersion,
  cloneBare,
  fetchDefaultBranch,
  MIN_GIT_VERSION,
  mapCloneError,
  parseGitVersion,
} from './clone';
import { createStubRunner, gitFailed } from './testing/stub-runner';

const opts = { signal: new AbortController().signal };

describe('parseGitVersion', () => {
  it.each([
    ['git version 2.43.0', { major: 2, minor: 43 }],
    ['git version 2.39.5 (Apple Git-154)\n', { major: 2, minor: 39 }],
    ['git version 2.9.0.windows.1', { major: 2, minor: 9 }],
    ['not git', null],
    ['', null],
  ])('%j', (output, expected) => {
    expect(parseGitVersion(output)).toEqual(expected);
  });
});

describe('assertGitVersion', () => {
  const versionOf = (text: string) => createStubRunner(() => text);

  it('requires git 2.32', () => {
    expect(MIN_GIT_VERSION).toEqual({ major: 2, minor: 32 });
  });

  it('accepts the minimum and newer versions, including 2.38.1', async () => {
    expect(await assertGitVersion(versionOf('git version 2.32.0'), opts)).toEqual({
      major: 2,
      minor: 32,
    });
    expect(await assertGitVersion(versionOf('git version 2.38.1'), opts)).toEqual({
      major: 2,
      minor: 38,
    });
    expect(await assertGitVersion(versionOf('git version 2.50.1'), opts)).toEqual({
      major: 2,
      minor: 50,
    });
    expect(await assertGitVersion(versionOf('git version 3.0.0'), opts)).toEqual({
      major: 3,
      minor: 0,
    });
  });

  it('rejects older and unparseable versions with GIT_FAILED', async () => {
    for (const text of ['git version 2.31.9', 'git version 1.9.0', 'weird']) {
      await expect(assertGitVersion(versionOf(text), opts)).rejects.toMatchObject({
        code: 'GIT_FAILED',
      });
    }
  });
});

describe('mapCloneError', () => {
  const failedWith = (stderr: string) => mapCloneError(gitFailed(128, stderr));

  it('maps a timeout to CLONE_TIMEOUT (retryable)', () => {
    const mapped = mapCloneError(new AppError('GIT_TIMEOUT', 'slow'));
    expect(mapped).toMatchObject({ code: 'CLONE_TIMEOUT', retryable: true });
  });

  it.each([
    ["fatal: repository 'https://github.com/o/r/' not found", 'REPO_NOT_FOUND'],
    [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      'REPO_NOT_FOUND',
    ],
    ["fatal: Authentication failed for 'https://github.com/o/r/'", 'GITHUB_AUTH'],
    ['remote: Invalid username or token.', 'GITHUB_AUTH'],
    ['fatal: unable to access: The requested URL returned error: 403', 'GITHUB_AUTH'],
    ['fatal: something else', 'GIT_FAILED'],
  ])('%s -> %s', (stderr, code) => {
    expect(failedWith(stderr)).toMatchObject({ code });
  });

  it('passes other errors through unchanged', () => {
    const aborted = new AppError('ABORTED', 'stop');
    expect(mapCloneError(aborted)).toBe(aborted);
    const plain = new Error('x');
    expect(mapCloneError(plain)).toBe(plain);
  });
});

describe('cloneBare', () => {
  it('clones bare, single-branch and tagless into a temp sibling, and rejects an empty remote', async () => {
    const git = createStubRunner((args) => (args[0] === 'rev-parse' ? gitFailed(1) : ''));
    const error = await cloneBare(
      git,
      { url: 'https://github.com/o/r', dir: '/data/r.git' },
      opts,
    ).catch((e) => e);
    expect(isAppError(error, 'REPO_EMPTY')).toBe(true);
    const cloneArgs = git.calls[0]?.args ?? [];
    expect(cloneArgs.slice(0, 6)).toEqual([
      'clone',
      '--bare',
      '--single-branch',
      '--no-tags',
      '--end-of-options',
      'https://github.com/o/r',
    ]);
    expect(cloneArgs[6]).toMatch(/^\/data\/r\.git\.tmp-[0-9a-f]{12}$/);
    // The temp directory is what gets inspected, never the final path.
    expect(git.calls[1]?.cwd).toBe(cloneArgs[6]);
  });

  it('translates clone failures', async () => {
    const git = createStubRunner(() => gitFailed(128, "fatal: repository 'x' not found"));
    await expect(cloneBare(git, { url: 'u', dir: '/tmp/d' }, opts)).rejects.toMatchObject({
      code: 'REPO_NOT_FOUND',
    });
  });
});

describe('fetchDefaultBranch', () => {
  it('force-updates the branch, prunes, skips tags, and repoints HEAD', async () => {
    const git = createStubRunner(() => '');
    await fetchDefaultBranch(git, '/data/r.git', 'release/1.x', opts);
    expect(git.calls.map((c) => c.args)).toEqual([
      [
        'fetch',
        '--prune',
        '--no-tags',
        '--end-of-options',
        'origin',
        '+refs/heads/release/1.x:refs/heads/release/1.x',
      ],
      ['symbolic-ref', 'HEAD', 'refs/heads/release/1.x'],
    ]);
    expect(git.calls[0]?.cwd).toBe('/data/r.git');
  });

  it.each(['feature/ünï', 'ファイル', 'a@b', 'release-1.0', 'x+y'])(
    'accepts the branch name %j',
    async (branch) => {
      const git = createStubRunner(() => '');
      await fetchDefaultBranch(git, '/d', branch, opts);
      expect(git.calls).toHaveLength(2);
    },
  );

  it.each([
    '-evil',
    'a..b',
    'with space',
    'x;y\u0000z',
    'tab\there',
    'new\nline',
    'a:b',
    'glob*',
    'del\u007f',
    '',
  ])('rejects the unsafe branch %j with GIT_FAILED before running git', async (branch) => {
    const git = createStubRunner(() => '');
    const error = await fetchDefaultBranch(git, '/d', branch, opts).catch((e) => e);
    expect(error).toMatchObject({ code: 'GIT_FAILED' });
    expect(git.calls).toEqual([]);
  });
});
