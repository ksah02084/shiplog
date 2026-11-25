import { randomBytes } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import { AppError, isAppError } from '@shiplog/core';
import type { GitOptions } from './options';
import { headSha } from './refs';
import type { GitRunner } from './run-git';

/** Minimum git version (ADR 0002). */
export const MIN_GIT_VERSION = { major: 2, minor: 32 } as const;

const VERSION_RE = /^git version (\d+)\.(\d+)/;
// Characters git forbids in ref names; refusing them keeps a branch from changing the refspec.
const BRANCH_FORBIDDEN_RE = /[\s~^:?*[\\]/;

export interface GitVersion {
  major: number;
  minor: number;
}

/** Parses `git --version` output such as `git version 2.43.0` or `git version 2.39.5 (Apple Git-154)`. */
export function parseGitVersion(output: string): GitVersion | null {
  const match = VERSION_RE.exec(output.trim());
  return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}

/** Throws `GIT_FAILED` when git is missing, unparseable, or older than `MIN_GIT_VERSION`. */
export async function assertGitVersion(git: GitRunner, opts: GitOptions): Promise<GitVersion> {
  const output = await git.runToString(['--version'], opts);
  const version = parseGitVersion(output);
  const isOld =
    version !== null &&
    (version.major < MIN_GIT_VERSION.major ||
      (version.major === MIN_GIT_VERSION.major && version.minor < MIN_GIT_VERSION.minor));
  if (version === null || isOld) {
    throw new AppError(
      'GIT_FAILED',
      `git >= ${MIN_GIT_VERSION.major}.${MIN_GIT_VERSION.minor} is required, found: ${output.trim()}`,
    );
  }
  return version;
}

/**
 * Bare, single-branch, tagless clone of `url` into `dir`. The clone goes to a temporary sibling
 * directory that is renamed into place on success and removed on any failure, so `dir` never holds
 * a half-written repository. The token (if any) travels in the runner's environment, so it never
 * lands in argv or the new repository's config. Throws `REPO_EMPTY` when the remote has no commits,
 * `CLONE_TIMEOUT` on timeout, `REPO_NOT_FOUND`/`GITHUB_AUTH` when the remote refuses.
 */
export async function cloneBare(
  git: GitRunner,
  req: { url: string; dir: string },
  opts: GitOptions,
): Promise<void> {
  const tempDir = `${req.dir}.tmp-${randomBytes(6).toString('hex')}`;
  try {
    await git.runToString(
      ['clone', '--bare', '--single-branch', '--no-tags', '--end-of-options', req.url, tempDir],
      opts,
    );
    if ((await headSha(git, tempDir, opts)) === null) {
      throw new AppError('REPO_EMPTY', 'repository has no commits');
    }
    await rename(tempDir, req.dir).catch((error: unknown) => {
      throw new AppError('GIT_FAILED', 'could not move the clone into place', { cause: error });
    });
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw mapCloneError(error);
  }
}

/**
 * Updates the local branch to the remote's (`+refs/heads/<b>:refs/heads/<b> --prune --no-tags`)
 * and points HEAD at it, so a renamed default branch is followed.
 */
export async function fetchDefaultBranch(
  git: GitRunner,
  repoDir: string,
  branch: string,
  opts: GitOptions,
): Promise<void> {
  assertSafeBranch(branch);
  const ref = `refs/heads/${branch}`;
  try {
    await git.runToString(
      ['fetch', '--prune', '--no-tags', '--end-of-options', 'origin', `+${ref}:${ref}`],
      { ...opts, cwd: repoDir },
    );
  } catch (error) {
    throw mapCloneError(error);
  }
  await git.runToString(['symbolic-ref', 'HEAD', ref], { ...opts, cwd: repoDir });
}

/**
 * Writes a commit-graph with changed-path Bloom filters for everything reachable. History walks
 * of a single path (`git blame`) skip commits that did not touch it, which makes blame of a large
 * repository several times faster. Callers treat a failure as non-fatal: it only costs speed.
 */
export async function writeCommitGraph(
  git: GitRunner,
  repoDir: string,
  opts: GitOptions,
): Promise<void> {
  await git.runToString(['commit-graph', 'write', '--reachable', '--changed-paths'], {
    ...opts,
    cwd: repoDir,
  });
}

/** Any branch name is fine unless it could be read as an option or change the refspec. */
function assertSafeBranch(branch: string): void {
  const reason = unsafeBranchReason(branch);
  if (reason !== null) {
    throw new AppError('GIT_FAILED', `refusing branch name: ${reason}`, {
      details: { reason },
    });
  }
}

function hasControlCharacter(text: string): boolean {
  return [...text].some((char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

function unsafeBranchReason(branch: string): string | null {
  if (branch === '') return 'empty';
  if (branch.startsWith('-')) return 'starts with a dash';
  if (hasControlCharacter(branch)) return 'contains a control character';
  if (branch.includes('..')) return 'contains ..';
  if (BRANCH_FORBIDDEN_RE.test(branch)) return 'contains a character git forbids in ref names';
  return null;
}

/** Translates network failures into domain codes; the stderr in `details` is already scrubbed. */
export function mapCloneError(error: unknown): unknown {
  if (!isAppError(error)) return error;
  if (error.code === 'GIT_TIMEOUT') {
    return new AppError('CLONE_TIMEOUT', error.message, { cause: error, details: error.details });
  }
  if (error.code !== 'GIT_FAILED') return error;
  const stderr = String(error.details?.stderr ?? '');
  if (/authentication failed|invalid username or (password|token)|error: 40[13]/i.test(stderr)) {
    return new AppError('GITHUB_AUTH', 'git remote rejected the credentials', {
      cause: error,
      details: error.details,
    });
  }
  // GitHub answers unknown and inaccessible repositories alike; with prompts disabled git reports
  // "could not read Username".
  if (/repository .* not found|could not read username|error: 404/i.test(stderr)) {
    return new AppError('REPO_NOT_FOUND', 'repository not found or not accessible', {
      cause: error,
      details: error.details,
    });
  }
  return error;
}
