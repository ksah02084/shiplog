import { eq } from 'drizzle-orm';
import type { Db } from '../client';
import { httpEtags } from '../schema';

export interface EtagRecord {
  etag: string;
  lastModified: string | null;
  body: unknown;
}

/** The stored validator and body for a conditional request key, or null. */
export async function getEtag(db: Db, key: string): Promise<EtagRecord | null> {
  const [row] = await db
    .select({ etag: httpEtags.etag, lastModified: httpEtags.lastModified, body: httpEtags.body })
    .from(httpEtags)
    .where(eq(httpEtags.key, key))
    .limit(1);
  return row ?? null;
}
