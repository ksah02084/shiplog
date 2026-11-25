import { AppError } from '@shiplog/core';
import { type GitOptions, streamOptions } from './options';
import type { GitRunner } from './run-git';

export interface GitBlob {
  /** The object name git echoed back (the sha for sha inputs). */
  sha: string;
  /** Null when the object is missing or larger than `maxBytes`. */
  content: Buffer | null;
  /** Set when the object exceeded `maxBytes`; its bytes were skipped without buffering. */
  tooLarge?: true;
}

export interface ReadBlobsOptions extends GitOptions {
  /** Objects larger than this yield `{ content: null, tooLarge: true }`. */
  maxBytes?: number;
}

const LF = 0x0a;
const MAX_HEADER_BYTES = 4096;

/**
 * Reads objects through one `git cat-file --batch` process, in input order. `names` are object
 * names (shas, or `HEAD:path`); they must not contain newlines. Each returned blob is held in
 * memory, so set `maxBytes` when reading arbitrary files.
 */
export async function* readBlobs(
  git: GitRunner,
  repoDir: string,
  names: AsyncIterable<string> | Iterable<string>,
  opts: ReadBlobsOptions,
): AsyncGenerator<GitBlob> {
  const { maxBytes, ...gitOpts } = opts;
  const output = git.run(['cat-file', '--batch'], {
    ...streamOptions(gitOpts),
    cwd: repoDir,
    stdin: requestLines(names),
  });

  // Header phase collects a short line; body phase collects chunks and joins them once per object.
  let headerParts: Buffer[] = [];
  let headerLength = 0;
  let body: { sha: string; size: number; remaining: number; chunks: Buffer[] | null } | null = null;

  for await (const chunk of output) {
    let pos = 0;
    while (pos < chunk.length) {
      if (body === null) {
        const end = chunk.indexOf(LF, pos);
        const piece = chunk.subarray(pos, end === -1 ? chunk.length : end);
        headerParts.push(piece);
        headerLength += piece.length;
        if (headerLength > MAX_HEADER_BYTES) throw parseError('header too long');
        if (end === -1) break;
        pos = end + 1;
        const parsed = parseHeader(Buffer.concat(headerParts, headerLength).toString('utf8'));
        headerParts = [];
        headerLength = 0;
        if (parsed.size === null) {
          yield { sha: parsed.sha, content: null };
          continue;
        }
        const skip = maxBytes !== undefined && parsed.size > maxBytes;
        if (skip) yield { sha: parsed.sha, content: null, tooLarge: true };
        // Content is followed by one LF.
        body = {
          sha: parsed.sha,
          size: parsed.size,
          remaining: parsed.size + 1,
          chunks: skip ? null : [],
        };
        continue;
      }
      const take = Math.min(body.remaining, chunk.length - pos);
      body.chunks?.push(chunk.subarray(pos, pos + take));
      body.remaining -= take;
      pos += take;
      if (body.remaining === 0) {
        if (body.chunks) {
          const joined = Buffer.concat(body.chunks, body.size + 1);
          yield { sha: body.sha, content: joined.subarray(0, body.size) };
        }
        body = null;
      }
    }
  }
  if (body !== null || headerLength > 0) throw parseError('output ended mid-object');
}

/** Contents of `path` at HEAD as lossy UTF-8; null when HEAD or the file does not exist. */
export async function readFileAtHead(
  git: GitRunner,
  repoDir: string,
  path: string,
  opts: GitOptions,
): Promise<string | null> {
  let content: Buffer | null = null;
  // Drain the stream so git exits on its own instead of being killed.
  for await (const blob of readBlobs(git, repoDir, [`HEAD:${path}`], opts)) {
    content = blob.content;
  }
  return content === null ? null : content.toString('utf8');
}

async function* requestLines(
  names: AsyncIterable<string> | Iterable<string>,
): AsyncGenerator<string> {
  for await (const name of names) {
    if (name.includes('\n')) {
      throw new AppError('INTERNAL', 'object name must not contain a newline');
    }
    yield `${name}\n`;
  }
}

function parseHeader(line: string): { sha: string; size: number | null } {
  // Names such as `HEAD:a b.txt` contain spaces, so match the suffix instead of splitting.
  if (line.endsWith(' missing')) return { sha: line.slice(0, -' missing'.length), size: null };
  const parts = line.split(' ');
  const size = Number(parts[2]);
  if (parts.length !== 3 || !Number.isSafeInteger(size)) throw parseError('malformed header');
  return { sha: parts[0] as string, size };
}

function parseError(message: string): AppError {
  return new AppError('GIT_PARSE_ERROR', `git cat-file parse error: ${message}`);
}
