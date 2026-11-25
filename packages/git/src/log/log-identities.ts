import { AppError, type IdentityCommit } from '@shiplog/core';
import { type GitOptions, streamOptions } from '../options';
import type { GitRunner } from '../run-git';
import { splitBytes } from '../stream';
import { TRAILER_SEPARATOR } from './format';

const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const FIELDS_PER_COMMIT = 5;

/**
 * Header only: sha, author name, author email, author date and the unfolded co-author trailers.
 * With `-z` git ends every record with a NUL, so the stream is five NUL-terminated fields per
 * commit, read by position.
 */
const IDENTITY_FORMAT = [
  '%H',
  '%an',
  '%ae',
  '%aI',
  '%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x1c)',
].join('%x00');

/**
 * Streams who authored (and co-authored) every non-merge commit reachable from `range`, without
 * numstat or rename detection: much lighter than `logCommits` when only identities matter
 * (identity resolution). Same walk, same hardening and options as `logCommits`; the output is
 * accepted by `aliasesFromCommits`.
 */
export async function* logIdentities(
  git: GitRunner,
  repoDir: string,
  range: string,
  opts: GitOptions,
): AsyncGenerator<IdentityCommit> {
  const args = [
    'log',
    '--no-merges',
    '-z',
    '--no-color',
    `--format=${IDENTITY_FORMAT}`,
    '--end-of-options',
    range,
    '--',
  ];
  const stream = git.run(args, { ...streamOptions(opts), cwd: repoDir });
  let fields: string[] = [];
  for await (const token of splitBytes(stream, 0x00)) {
    fields.push(token.toString('utf8'));
    if (fields.length < FIELDS_PER_COMMIT) continue;
    yield toIdentityCommit(fields as [string, string, string, string, string]);
    fields = [];
  }
  if (fields.length > 0) throw new AppError('GIT_PARSE_ERROR', 'git log output ended mid-commit');
}

function toIdentityCommit([sha, authorName, authorEmail, date, trailers]: [
  string,
  string,
  string,
  string,
  string,
]): IdentityCommit {
  const authoredAt = new Date(date);
  if (!SHA_RE.test(sha) || Number.isNaN(authoredAt.getTime())) {
    throw new AppError('GIT_PARSE_ERROR', 'git log parse error: invalid identity record', {
      details: { sha: sha.slice(0, 64) },
    });
  }
  return {
    sha,
    authorName,
    authorEmail,
    authoredAt,
    coAuthorTrailers: trailers
      .split(TRAILER_SEPARATOR)
      .map((value) => value.trim())
      .filter((value) => value !== ''),
  };
}
