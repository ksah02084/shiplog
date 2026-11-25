import { parseReverts } from '@shiplog/core';
import { type GitOptions, streamOptions } from './options';
import type { GitRunner } from './run-git';
import { splitStream } from './stream';

/**
 * Second pass over history (METRICS §7.5): for every non-merge commit reachable from HEAD whose
 * message says `This reverts commit <sha>` (any letter case), the shas it names, keyed by the
 * reverting commit. Shas keep the form written in the message (full for `git revert`, possibly
 * abbreviated when typed by hand).
 */
export async function revertedShas(
  git: GitRunner,
  repoDir: string,
  opts: GitOptions,
): Promise<Map<string, readonly string[]>> {
  const args = [
    'log',
    '--no-merges',
    '-z',
    '-i',
    '--grep=This reverts commit',
    '--format=%H%x00%B',
    '--end-of-options',
    'HEAD',
    '--',
  ];
  const reverts = new Map<string, readonly string[]>();
  // With -z the stream is `sha NUL body NUL` pairs.
  let sha: string | null = null;
  for await (const token of splitStream(
    git.run(args, { ...streamOptions(opts), cwd: repoDir }),
    '\0',
  )) {
    if (sha === null) {
      sha = token;
      continue;
    }
    const reverted = parseReverts(token);
    if (reverted.length > 0) reverts.set(sha, reverted);
    sha = null;
  }
  return reverts;
}
