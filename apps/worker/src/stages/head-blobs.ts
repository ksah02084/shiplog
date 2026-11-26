import {
  BINARY_PROBE_BYTES,
  batched,
  COUNTED_CLASSES,
  classifyPath,
  type GitAttributes,
  hasGeneratedMarker,
  hasNulByte,
} from '@shiplog/core';
import { getBlobStats } from '@shiplog/db/worker';
import { writeBlobStats } from '@shiplog/db/write';
import { lsTree, readBlobs } from '@shiplog/git';
import type { WorkerDeps } from '../deps';

/** Blobs up to this size are read whole through one `cat-file --batch` process. */
export const MAX_BUFFERED_BLOB_BYTES = 1024 * 1024;
/** Bigger blobs are streamed; beyond this size lines are not counted (`line_count` is null). */
export const MAX_COUNTED_BLOB_BYTES = 50 * 1024 * 1024;
const BATCH_SIZE = 500;
const LF = 0x0a;

export interface HeadBlobLimits {
  bufferedBytes: number;
  countedBytes: number;
}

export const DEFAULT_BLOB_LIMITS: HeadBlobLimits = {
  bufferedBytes: MAX_BUFFERED_BLOB_BYTES,
  countedBytes: MAX_COUNTED_BLOB_BYTES,
};

const NO_MARKERS: ReadonlySet<string> = new Set();

/**
 * True when HEAD blob facts are collected for `path`: it would count (source, test, docs, config)
 * by its path alone, before generated markers or binary content are known. The single definition
 * shared by `readHeadBlobFacts` and the HEAD snapshot, so the files that are inspected and the
 * files that get a line count cannot drift apart.
 */
export function isInspectedPath(path: string, attributes: GitAttributes): boolean {
  return COUNTED_CLASSES.has(classifyPath(path, { attributes, generatedPaths: NO_MARKERS }));
}

export interface HeadBlobFacts {
  /** HEAD paths whose blob starts with a generated-code marker (METRICS §2.5 rule 4). */
  generatedPaths: Set<string>;
  /** HEAD paths whose blob contains a NUL byte (METRICS §2.5 rule 5). */
  binaryPaths: Set<string>;
}

interface BlobFacts {
  blobSha: string;
  lineCount: number | null;
  byteSize: number;
  isBinary: boolean;
  hasGeneratedMarker: boolean;
}

/** Newlines in `chunk`, counted with `indexOf` so the scan runs in native code. */
export function countNewlines(chunk: Uint8Array): number {
  let count = 0;
  for (let at = chunk.indexOf(LF); at !== -1; at = chunk.indexOf(LF, at + 1)) count += 1;
  return count;
}

/** Lines of a whole blob: newlines, plus one for a last line without a terminator. */
export function countLines(content: Uint8Array): number {
  if (content.length === 0) return 0;
  const lines = countNewlines(content);
  return content[content.length - 1] === LF ? lines : lines + 1;
}

/**
 * Inspects a blob without holding it in memory: the first 8 KB decide markers and binary
 * content, and the stream is read on only to count lines (up to `limits.countedBytes`).
 */
async function inspectStreamedBlob(
  deps: Pick<WorkerDeps, 'git'>,
  input: {
    repoDir: string;
    blobSha: string;
    size: number;
    limits: HeadBlobLimits;
    signal: AbortSignal;
  },
): Promise<BlobFacts> {
  const isCounted = input.size <= input.limits.countedBytes;
  const head: Buffer[] = [];
  let headBytes = 0;
  let newlines = 0;
  let lastByte = -1;
  const stream = deps.git.run(['cat-file', 'blob', input.blobSha], {
    signal: input.signal,
    cwd: input.repoDir,
  });
  for await (const chunk of stream) {
    if (headBytes < BINARY_PROBE_BYTES) {
      head.push(chunk);
      headBytes += chunk.length;
    }
    if (isCounted) {
      newlines += countNewlines(chunk);
      lastByte = chunk[chunk.length - 1] ?? lastByte;
    } else if (headBytes >= BINARY_PROBE_BYTES) {
      break;
    }
  }
  const prefix = Buffer.concat(head);
  return {
    blobSha: input.blobSha,
    lineCount: !isCounted ? null : input.size === 0 ? 0 : lastByte === LF ? newlines : newlines + 1,
    byteSize: input.size,
    isBinary: hasNulByte(prefix),
    hasGeneratedMarker: hasGeneratedMarker(prefix),
  };
}

/**
 * Finds the HEAD paths that the history classification needs blob content for: generated-code
 * markers and binary content. Only files that would otherwise count (source, test, docs, config)
 * are inspected, each distinct blob once, and `blob_stats` caches the result per blob sha. Small
 * blobs are read in batches; big ones are streamed, so memory stays bounded by one batch of
 * small blobs plus one chunk.
 */
export async function readHeadBlobFacts(
  deps: Pick<WorkerDeps, 'db' | 'git'>,
  input: {
    repoId: number;
    repoDir: string;
    headSha: string;
    attributes: GitAttributes;
    signal: AbortSignal;
    limits?: HeadBlobLimits;
    onProgress?: (inspected: number) => Promise<void>;
  },
): Promise<HeadBlobFacts> {
  const { db, git } = deps;
  const { signal } = input;
  const limits = input.limits ?? DEFAULT_BLOB_LIMITS;
  const facts: HeadBlobFacts = { generatedPaths: new Set(), binaryPaths: new Set() };

  async function* candidates() {
    for await (const entry of lsTree(git, input.repoDir, input.headSha, { signal })) {
      if (isInspectedPath(entry.path, input.attributes)) yield entry;
    }
  }

  let inspected = 0;
  for await (const batch of batched(candidates(), BATCH_SIZE)) {
    const sizes = new Map(batch.map((entry) => [entry.blobSha, entry.size]));
    const known = await getBlobStats(db, input.repoId, [...sizes.keys()]);
    const unknown = [...sizes].filter(([sha]) => !known.has(sha));
    const fresh: BlobFacts[] = [];

    const small = unknown.filter(([, size]) => size <= limits.bufferedBytes).map(([sha]) => sha);
    for await (const blob of readBlobs(git, input.repoDir, small, {
      signal,
      maxBytes: limits.bufferedBytes,
    })) {
      if (blob.content === null) continue;
      fresh.push({
        blobSha: blob.sha,
        lineCount: countLines(blob.content),
        byteSize: blob.content.length,
        isBinary: hasNulByte(blob.content),
        hasGeneratedMarker: hasGeneratedMarker(blob.content),
      });
    }
    for (const [blobSha, size] of unknown.filter(([, size]) => size > limits.bufferedBytes)) {
      fresh.push(
        await inspectStreamedBlob(deps, { repoDir: input.repoDir, blobSha, size, limits, signal }),
      );
    }

    await writeBlobStats(db, { repoId: input.repoId, blobs: fresh });
    for (const stats of fresh) known.set(stats.blobSha, stats);
    for (const entry of batch) {
      const stats = known.get(entry.blobSha);
      if (stats?.hasGeneratedMarker) facts.generatedPaths.add(entry.path);
      if (stats?.isBinary) facts.binaryPaths.add(entry.path);
    }
    inspected += batch.length;
    await input.onProgress?.(inspected);
  }
  return facts;
}
