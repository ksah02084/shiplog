import { isAppError } from '@shiplog/core';
import { type GitOptions, streamOptions } from './options';
import type { GitRunner } from './run-git';
import { splitStream } from './stream';

/** Resolves `HEAD` to a commit sha; null when the repository has no commits. */
export async function headSha(
  git: GitRunner,
  repoDir: string,
  opts: GitOptions,
): Promise<string | null> {
  try {
    const out = await git.runToString(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
      ...opts,
      cwd: repoDir,
    });
    return out.trim() || null;
  } catch (error) {
    if (exitedWith(error, 1)) return null;
    throw error;
  }
}

/** True when `ancestor` is reachable from `descendant` (false after a force-push). */
export async function isAncestor(
  git: GitRunner,
  repoDir: string,
  ancestor: string,
  descendant: string,
  opts: GitOptions,
): Promise<boolean> {
  const args = ['merge-base', '--is-ancestor', '--end-of-options', ancestor, descendant];
  try {
    await git.runToString(args, { ...opts, cwd: repoDir });
    return true;
  } catch (error) {
    // Exit code 1 is the answer "no"; anything else (bad object, I/O) is a real failure.
    if (exitedWith(error, 1)) return false;
    throw error;
  }
}

/** Best common ancestor of two commits; null when the histories are unrelated. */
export async function mergeBase(
  git: GitRunner,
  repoDir: string,
  a: string,
  b: string,
  opts: GitOptions,
): Promise<string | null> {
  try {
    const out = await git.runToString(['merge-base', '--end-of-options', a, b], {
      ...opts,
      cwd: repoDir,
    });
    return out.trim() || null;
  } catch (error) {
    if (exitedWith(error, 1)) return null;
    throw error;
  }
}

/** Streams the shas of all non-merge commits reachable from `rev` (reconciliation, ARCHITECTURE §6). */
export function revListNoMerges(
  git: GitRunner,
  repoDir: string,
  rev: string,
  opts: GitOptions,
): AsyncIterable<string> {
  return shaLines(git, repoDir, ['--no-merges'], rev, opts);
}

/** Streams the shas on the first-parent chain of `rev`, merges included (`is_first_parent`). */
export function firstParentShas(
  git: GitRunner,
  repoDir: string,
  rev: string,
  opts: GitOptions,
): AsyncIterable<string> {
  return shaLines(git, repoDir, ['--first-parent'], rev, opts);
}

/**
 * The shas among `shas` that are not reachable from `head` (blame segments left pointing to
 * commits a force-push dropped). `git rev-list --stdin ^head` lists what is reachable from the
 * given commits but not from `head`, which contains every unreachable input itself and never a
 * reachable one. If an object is missing from the clone git cannot answer for the whole batch,
 * and every input is reported unreachable: the caller then recomputes more than it strictly needs,
 * never less.
 */
export async function unreachableFrom(
  git: GitRunner,
  repoDir: string,
  head: string,
  shas: readonly string[],
  opts: GitOptions,
): Promise<Set<string>> {
  const input = new Set(shas);
  if (input.size === 0) return new Set();
  if (!shas.every((sha) => SHA_RE.test(sha))) return input;
  const args = ['rev-list', '--stdin', '--end-of-options', `^${head}`, '--'];
  const stdin = shas.map((sha) => `${sha}\n`);
  const unreachable = new Set<string>();
  try {
    for await (const sha of splitStream(
      git.run(args, { ...streamOptions(opts), cwd: repoDir, stdin }),
      '\n',
    )) {
      if (input.has(sha)) unreachable.add(sha);
    }
  } catch (error) {
    if (isAppError(error, 'GIT_FAILED')) return input;
    throw error;
  }
  return unreachable;
}

const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

function shaLines(
  git: GitRunner,
  repoDir: string,
  flags: string[],
  rev: string,
  opts: GitOptions,
): AsyncIterable<string> {
  const args = ['rev-list', ...flags, '--end-of-options', rev, '--'];
  return splitStream(git.run(args, { ...streamOptions(opts), cwd: repoDir }), '\n');
}

function exitedWith(error: unknown, code: number): boolean {
  return isAppError(error, 'GIT_FAILED') && error.details?.exitCode === code;
}
