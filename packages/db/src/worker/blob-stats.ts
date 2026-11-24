import { batched } from '@shiplog/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../client';
import { blobStats } from '../schema';

const LOOKUP_BATCH_SIZE = 1000;

export interface BlobStatsRecord {
  blobSha: string;
  lineCount: number | null;
  byteSize: number;
  isBinary: boolean;
  hasGeneratedMarker: boolean;
}

/** Cached `blob_stats` among `blobShas`, keyed by blob sha. */
export async function getBlobStats(
  db: Db,
  repoId: number,
  blobShas: readonly string[],
): Promise<Map<string, BlobStatsRecord>> {
  const found = new Map<string, BlobStatsRecord>();
  for await (const batch of batched(blobShas, LOOKUP_BATCH_SIZE)) {
    const rows = await db
      .select({
        blobSha: blobStats.blobSha,
        lineCount: blobStats.lineCount,
        byteSize: blobStats.byteSize,
        isBinary: blobStats.isBinary,
        hasGeneratedMarker: blobStats.hasGeneratedMarker,
      })
      .from(blobStats)
      .where(and(eq(blobStats.repoId, repoId), inArray(blobStats.blobSha, batch)));
    for (const row of rows) found.set(row.blobSha, row);
  }
  return found;
}
