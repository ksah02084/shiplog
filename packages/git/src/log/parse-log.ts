import { AppError, type RawCommit, type RawFileChange } from '@shiplog/core';
import { decodePath } from '../path-encoding';
import { splitBytes } from '../stream';
import { HEADER_TOKEN_COUNT, RECORD_SEPARATOR, TRAILER_SEPARATOR } from './format';

const RECORD_BYTE = RECORD_SEPARATOR.charCodeAt(0);
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const COUNT_RE = /^(?:\d+|-)$/;
const TAB = 0x09;
const LF = 0x0a;

type Counts = { additions: number | null; deletions: number | null };
type Header = Omit<RawCommit, 'files'>;

/** Parses raw `git log -z --numstat` stdout (see `LOG_FORMAT`) as a stream of commits. */
export function parseLogStream(chunks: AsyncIterable<Buffer>): AsyncGenerator<RawCommit> {
  return parseLog(splitBytes(chunks, 0x00));
}

/**
 * Parses NUL-delimited tokens. A commit is its header tokens (the first starts with 0x1e) followed
 * by entry tokens `add\tdel\tpath`, or `add\tdel\t` plus two path tokens (old, new) for renames and
 * copies. Everything is read by position, so no byte value inside a field can shift the framing.
 * Paths that are not valid UTF-8 are C-quoted and flagged with `pathEncoding: 'escaped'`.
 */
export async function* parseLog(tokens: AsyncIterable<Buffer>): AsyncGenerator<RawCommit> {
  let headerTokens: string[] | null = null;
  let current: { header: Header; files: RawFileChange[] } | null = null;
  let rename: (Counts & { oldPath?: Buffer }) | null = null;

  for await (const token of tokens) {
    if (headerTokens) {
      headerTokens.push(token.toString('utf8'));
      if (headerTokens.length === HEADER_TOKEN_COUNT) {
        current = { header: parseHeader(headerTokens), files: [] };
        headerTokens = null;
      }
      continue;
    }
    if (rename) {
      if (rename.oldPath === undefined) {
        rename.oldPath = token;
      } else {
        current?.files.push(fileChange(token, rename.oldPath, rename));
        rename = null;
      }
      continue;
    }
    if (token[0] === RECORD_BYTE) {
      if (current) yield { ...current.header, files: current.files };
      current = null;
      headerTokens = [token.toString('utf8', 1)];
      continue;
    }
    if (!current)
      throw new AppError('GIT_PARSE_ERROR', 'git log output does not start with a commit');
    const entry = parseEntry(token);
    if (!entry) throw parseError('malformed numstat entry', current.header.sha);
    if (entry.path.length === 0)
      rename = { additions: entry.additions, deletions: entry.deletions };
    else current.files.push(fileChange(entry.path, null, entry));
  }

  if (headerTokens) throw parseError('truncated commit header', headerTokens[0]);
  if (rename) throw parseError('truncated rename entry', current?.header.sha);
  if (current) yield { ...current.header, files: current.files };
}

/** Splits `[LF]add TAB del TAB path` at the first two tabs; the path may contain anything else. */
function parseEntry(token: Buffer): (Counts & { path: Buffer }) | null {
  const start = token[0] === LF ? 1 : 0;
  const firstTab = token.indexOf(TAB, start);
  if (firstTab === -1) return null;
  const secondTab = token.indexOf(TAB, firstTab + 1);
  if (secondTab === -1) return null;
  const add = token.toString('latin1', start, firstTab);
  const del = token.toString('latin1', firstTab + 1, secondTab);
  if (!COUNT_RE.test(add) || !COUNT_RE.test(del)) return null;
  return { additions: toCount(add), deletions: toCount(del), path: token.subarray(secondTab + 1) };
}

function fileChange(path: Buffer, oldPath: Buffer | null, counts: Counts): RawFileChange {
  const decoded = decodePath(path);
  const decodedOld = oldPath === null ? null : decodePath(oldPath);
  const change: RawFileChange = {
    path: decoded.path,
    oldPath: decodedOld === null ? null : decodedOld.path,
    additions: counts.additions,
    deletions: counts.deletions,
  };
  if (decoded.isEscaped || decodedOld?.isEscaped) change.pathEncoding = 'escaped';
  return change;
}

/** `-` is what numstat prints for binary files. */
function toCount(value: string): number | null {
  return value === '-' ? null : Number(value);
}

function parseHeader(tokens: string[]): Header {
  const [
    sha,
    parents,
    authorName,
    authorEmail,
    authoredAt,
    committerName,
    committerEmail,
    committedAt,
    subject,
    trailers,
  ] = tokens as [string, string, string, string, string, string, string, string, string, string];
  if (!SHA_RE.test(sha)) throw parseError('invalid commit sha', sha);
  return {
    sha,
    parents: parents === '' ? [] : parents.split(' '),
    authorName,
    authorEmail,
    authoredAt: toDate(authoredAt, sha),
    committerName,
    committerEmail,
    committedAt: toDate(committedAt, sha),
    subject,
    coAuthorTrailers: trailers
      .split(TRAILER_SEPARATOR)
      .map((value) => value.trim())
      .filter((value) => value !== ''),
  };
}

function toDate(value: string, sha: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw parseError('invalid commit date', sha);
  return date;
}

function parseError(message: string, sha?: string): AppError {
  return new AppError('GIT_PARSE_ERROR', `git log parse error: ${message}`, {
    details: sha === undefined ? undefined : { sha: sha.slice(0, 64) },
  });
}
