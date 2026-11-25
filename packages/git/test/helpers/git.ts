import type { RawCommit, RawFileChange } from '@shiplog/core';
import { createGitRunner, type GitRunner, logCommits } from '../../src';

/** A signal that never aborts, for tests that do not exercise cancellation. */
export const opts = { signal: new AbortController().signal };

export function newRunner(
  overrides: { token?: string; authScope?: string; timeoutMs?: number; protocols?: string[] } = {},
): GitRunner {
  return createGitRunner({
    timeoutMs: overrides.timeoutMs ?? 60_000,
    token: overrides.token,
    authScope: overrides.authScope,
    protocols: overrides.protocols,
    env: process.env,
  });
}

export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

export function readCommits(git: GitRunner, dir: string, range = 'HEAD'): Promise<RawCommit[]> {
  return collect(logCommits(git, dir, { range }, opts));
}

export function file(
  path: string,
  additions: number | null,
  deletions: number | null,
  oldPath: string | null = null,
): RawFileChange {
  return { path, oldPath, additions, deletions };
}

interface CommitSpec {
  sha: string;
  parents: string[];
  author: { name: string; email: string };
  committer?: { name: string; email: string };
  subject: string;
  /** ISO author date; the committer date defaults to it. */
  at: string;
  committedAt?: string;
  coAuthorTrailers?: string[];
  files: RawFileChange[];
}

/** A complete expected `RawCommit`. */
export function commit(spec: CommitSpec): RawCommit {
  const committer = spec.committer ?? spec.author;
  return {
    sha: spec.sha,
    parents: spec.parents,
    authorName: spec.author.name,
    authorEmail: spec.author.email,
    authoredAt: new Date(spec.at),
    committerName: committer.name,
    committerEmail: committer.email,
    committedAt: new Date(spec.committedAt ?? spec.at),
    subject: spec.subject,
    coAuthorTrailers: spec.coAuthorTrailers ?? [],
    files: spec.files,
  };
}

/** Commit fields that scenarios assert on, in a compact form. */
export function brief(c: RawCommit) {
  return { sha: c.sha, subject: c.subject, author: c.authorName, files: c.files };
}
