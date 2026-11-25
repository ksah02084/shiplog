import { AppError } from '@shiplog/core';
import { splitBytes } from '../stream';

/** Lines of one file that `git blame` attributes to one commit. */
export interface BlameSegment {
  commitSha: string;
  lines: number;
}

export interface BlameResult {
  /** Lines of the blamed file; the sum of the segments. */
  totalLines: number;
  /** One entry per commit, ordered by sha. */
  segments: BlameSegment[];
}

// `<sha> <line in the original file> <line in the final file> <number of lines>`
const HEADER_RE = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ \d+ (\d+)$/;
const MAX_HEADER_BYTES = 200;
const FILENAME_PREFIX = 'filename ';

function parseError(message: string): AppError {
  return new AppError('GIT_PARSE_ERROR', `git blame parse error: ${message}`);
}

/**
 * Sums the lines per commit of `git blame --incremental` output. Each record starts with a header
 * line, continues with `author …`, `summary …` and similar metadata (given once per commit), and
 * ends with `filename <path>`; only the header's line count matters here. Commits are blamed in
 * pieces (several records may name the same commit), so counts are added up per commit.
 */
export async function parseIncremental(chunks: AsyncIterable<Buffer>): Promise<BlameResult> {
  const lines = new Map<string, number>();
  let open: { sha: string; count: number } | null = null;
  for await (const line of splitBytes(chunks, 0x0a)) {
    if (open === null) {
      const header =
        line.length <= MAX_HEADER_BYTES ? HEADER_RE.exec(line.toString('latin1')) : null;
      if (!header) throw parseError('expected a record header');
      open = { sha: header[1] as string, count: Number(header[2]) };
      continue;
    }
    if (line.toString('latin1', 0, FILENAME_PREFIX.length) !== FILENAME_PREFIX) continue;
    lines.set(open.sha, (lines.get(open.sha) ?? 0) + open.count);
    open = null;
  }
  if (open !== null) throw parseError('output ended mid-record');
  const segments = [...lines].map(([commitSha, count]) => ({ commitSha, lines: count }));
  segments.sort((a, b) => (a.commitSha < b.commitSha ? -1 : 1));
  return { totalLines: segments.reduce((sum, s) => sum + s.lines, 0), segments };
}
