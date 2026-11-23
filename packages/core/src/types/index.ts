export type { RunWarning, RunWarningCode } from '../errors';

/** Exactly one class per path (METRICS §2.5). */
export type FileClass =
  | 'source'
  | 'test'
  | 'docs'
  | 'config'
  | 'generated'
  | 'vendored'
  | 'lockfile'
  | 'binary';

/** Pull request kind (METRICS §4.2). */
export type PrKind = 'feat' | 'fix' | 'refactor' | 'perf' | 'test' | 'docs' | 'chore' | 'other';

/** One numstat entry. `additions`/`deletions` are null for binary files (`-\t-`). */
export interface RawFileChange {
  path: string;
  oldPath: string | null;
  additions: number | null;
  deletions: number | null;
  /**
   * Set when `path` or `oldPath` is not valid UTF-8 and holds the git-style C-quoted bytes
   * (e.g. `caf\351.txt`) instead; such paths cannot be passed to git as arguments.
   */
  pathEncoding?: 'escaped';
}

/** A non-merge commit as read from `git log`, before identity resolution. */
export interface RawCommit {
  sha: string;
  parents: readonly string[];
  authorName: string;
  authorEmail: string;
  authoredAt: Date;
  committerName: string;
  committerEmail: string;
  committedAt: Date;
  subject: string;
  /** Raw `Co-authored-by` trailer values, e.g. `Ada <ada@example.com>`. */
  coAuthorTrailers: readonly string[];
  files: readonly RawFileChange[];
}

/** The part of a commit identity resolution needs: who authored it and who is credited. */
export type IdentityCommit = Pick<
  RawCommit,
  'sha' | 'authorName' | 'authorEmail' | 'authoredAt' | 'coAuthorTrailers'
>;

/** A GitHub account as seen through the API. `id` is the numeric user id. */
export interface GithubActor {
  id: number;
  login: string;
  isBot: boolean;
  /** Profile name, when the account has one. */
  name: string | null;
  avatarUrl: string | null;
}

/** Minimal structured logger; apps provide the implementation (CONVENTIONS §7). */
export interface Logger {
  debug(fields: Record<string, unknown>, msg: string): void;
  debug(msg: string): void;
  info(fields: Record<string, unknown>, msg: string): void;
  info(msg: string): void;
  warn(fields: Record<string, unknown>, msg: string): void;
  warn(msg: string): void;
  error(fields: Record<string, unknown>, msg: string): void;
  error(msg: string): void;
  child(bindings: Record<string, unknown>): Logger;
}

/** Injectable time source. */
export interface Clock {
  now(): Date;
}
