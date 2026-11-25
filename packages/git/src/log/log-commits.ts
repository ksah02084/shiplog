import { AppError, type RawCommit } from '@shiplog/core';
import { type GitOptions, streamOptions } from '../options';
import type { GitRunner } from '../run-git';
import { LOG_ARGS } from './format';
import { parseLogStream } from './parse-log';

export type CommitSelection = { range: string } | { shas: AsyncIterable<string> };

const SHA_ARG_RE = /^[0-9a-f]{7,64}$/i;

/**
 * Streams non-merge commits with numstat (ADR 0010). `range` is any revision expression, e.g.
 * `HEAD` or `<last_analyzed_sha>..HEAD`; `shas` reads exactly those commits (reconciliation).
 */
export function logCommits(
  git: GitRunner,
  repoDir: string,
  sel: CommitSelection,
  opts: GitOptions,
): AsyncIterable<RawCommit> {
  const runOpts = { ...streamOptions(opts), cwd: repoDir };
  if ('range' in sel) {
    // `--end-of-options` and the trailing `--` stop a range from being read as an option or a path.
    const args = [...LOG_ARGS, '--end-of-options', sel.range, '--'];
    return parseLogStream(git.run(args, runOpts));
  }
  const args = [...LOG_ARGS, '--no-walk', '--stdin'];
  return parseLogStream(git.run(args, { ...runOpts, stdin: shaLines(sel.shas) }));
}

async function* shaLines(shas: AsyncIterable<string>): AsyncGenerator<string> {
  for await (const sha of shas) {
    if (!SHA_ARG_RE.test(sha)) throw new AppError('INTERNAL', 'invalid sha passed to logCommits');
    yield `${sha}\n`;
  }
}
