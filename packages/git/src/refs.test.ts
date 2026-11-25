import { describe, expect, it } from 'vitest';
import { headSha, isAncestor, mergeBase } from './refs';
import { createStubRunner, gitFailed } from './testing/stub-runner';

const opts = { signal: new AbortController().signal };

describe('exit code handling', () => {
  it('treats exit code 1 as "no" and everything else as failure', async () => {
    const no = createStubRunner(() => gitFailed(1));
    expect(await isAncestor(no, '/r', 'a', 'b', opts)).toBe(false);
    expect(await mergeBase(no, '/r', 'a', 'b', opts)).toBeNull();
    expect(await headSha(no, '/r', opts)).toBeNull();

    const broken = createStubRunner(() => gitFailed(128, 'fatal: bad object'));
    await expect(isAncestor(broken, '/r', 'a', 'b', opts)).rejects.toMatchObject({
      code: 'GIT_FAILED',
    });
    await expect(mergeBase(broken, '/r', 'a', 'b', opts)).rejects.toMatchObject({
      code: 'GIT_FAILED',
    });
    await expect(headSha(broken, '/r', opts)).rejects.toMatchObject({ code: 'GIT_FAILED' });
  });

  it('returns trimmed output on success', async () => {
    const ok = createStubRunner(() => 'abc123\n');
    expect(await headSha(ok, '/r', opts)).toBe('abc123');
    expect(await mergeBase(ok, '/r', 'a', 'b', opts)).toBe('abc123');
    expect(await isAncestor(ok, '/r', 'a', 'b', opts)).toBe(true);
  });

  it('puts revisions after --end-of-options so they cannot be read as flags', async () => {
    const git = createStubRunner(() => 'x');
    await isAncestor(git, '/r', '--all', '-h', opts);
    await mergeBase(git, '/r', '--all', '-h', opts);
    expect(git.calls.map((c) => c.args)).toEqual([
      ['merge-base', '--is-ancestor', '--end-of-options', '--all', '-h'],
      ['merge-base', '--end-of-options', '--all', '-h'],
    ]);
  });
});
