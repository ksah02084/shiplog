import { AppError } from '@shiplog/core';
import { type GitOptions, streamOptions } from '../options';
import type { GitRunner } from '../run-git';
import { type BlameResult, parseIncremental } from './parse-incremental';

/**
 * Flags that define how lines are attributed (METRICS §3.4): `-w` ignores whitespace-only changes,
 * `-M` and `-C` follow lines moved or copied between files changed in the same commit. Part of the
 * cache key of stored blame results.
 */
export const BLAME_FLAGS: readonly string[] = ['-w', '-M', '-C'];

export interface BlameFileOptions extends GitOptions {
  headSha: string;
  /** A path as stored in the tree; not valid for `pathEncoding: 'escaped'` entries. */
  path: string;
  /** File of commit shas whose changes are skipped when attributing lines (formatting sweeps). */
  ignoreRevsFile?: string | null;
}

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Attributes every line of `path` at `headSha` to a commit with
 * `git blame --incremental -w -M -C [--ignore-revs-file <f>]`, streaming the output. Fails with
 * `GIT_TIMEOUT` when `timeoutMs` (or the idle limit) is exceeded, `GIT_FAILED` when git rejects
 * the path.
 */
export async function blameFile(
  git: GitRunner,
  repoDir: string,
  opts: BlameFileOptions,
): Promise<BlameResult> {
  const { headSha, path, ignoreRevsFile, ...gitOpts } = opts;
  if (!SHA_RE.test(headSha)) throw new AppError('INTERNAL', 'blame needs a full commit sha');
  const args = [
    'blame',
    '--incremental',
    ...BLAME_FLAGS,
    ...(ignoreRevsFile ? ['--ignore-revs-file', ignoreRevsFile] : []),
    headSha,
    '--',
    path,
  ];
  return parseIncremental(git.run(args, { ...streamOptions(gitOpts), cwd: repoDir }));
}
