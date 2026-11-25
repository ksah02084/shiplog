export const RECORD_SEPARATOR = '\x1e';
export const TRAILER_SEPARATOR = '\x1c';

/** Tokens in a commit header, after the record separator: sha, parents, ..., co-author trailers. */
export const HEADER_TOKEN_COUNT = 10;

/**
 * Commit header: 0x1e + sha, parents, author name/email/date, committer name/email/date, subject,
 * co-author trailers (joined by 0x1c). Fields are separated by NUL, which git cannot put in a name
 * or subject, so any other byte value is safe inside a field. With `-z` git ends the header with one
 * more NUL and then emits the numstat entries; the header is parsed by token position and the
 * 0x1e only marks where a new commit starts after the previous commit's entries.
 */
export const LOG_FORMAT = [
  '%x1e%H',
  '%P',
  '%an',
  '%ae',
  '%aI',
  '%cn',
  '%ce',
  '%cI',
  '%s',
  '%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x1c)',
].join('%x00');

/** Options shared by every history walk (ADR 0010: all non-merge commits, renames and copies). */
export const LOG_ARGS: readonly string[] = [
  'log',
  '--no-merges',
  '-M',
  '-C',
  '-z',
  '--numstat',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  `--format=${LOG_FORMAT}`,
];
