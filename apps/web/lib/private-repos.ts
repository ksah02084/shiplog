import { loadWebConfig } from '@shiplog/config';
import { createDb, type Db } from '@shiplog/db';
import { resolveRepo } from '@shiplog/db/read';
import { repoOfPath } from './repo-address';

// Whether a request is for a private repository, asked by the proxy so that every page of one can
// carry `X-Robots-Tag: noindex` (ARCHITECTURE 10) whatever the page is. The answer is cached for a
// short time per repository name, so a page view costs no query most of the time. Not marked
// `server-only` because the proxy is neither a server component nor a client one; it only runs on
// the server.

const TTL_MS = 30_000;
const MAX_ENTRIES = 500;

const cache = new Map<string, { isPrivate: boolean; expires: number }>();

// The same slot `lib/data.ts` uses, so a process holds one pool.
const globalForDb = globalThis as typeof globalThis & { __shiplogDb?: Db };

function db(): Db {
  globalForDb.__shiplogDb ??= createDb(loadWebConfig(process.env).databaseUrl, { max: 5 });
  return globalForDb.__shiplogDb;
}

/**
 * Whether the repository a path belongs to is private. False for paths that belong to none, and for
 * repositories that are not analyzed. When the database cannot answer, the answer is yes: a page
 * that cannot be checked is not offered to search engines (the page's own robots tag, decided
 * from the same data, is the authority when the database is back).
 */
export async function isPrivateRepoPath(pathname: string, now = Date.now()): Promise<boolean> {
  const repo = repoOfPath(pathname);
  if (!repo) return false;
  const key = `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.isPrivate;
  try {
    const known = await resolveRepo(db(), repo);
    const isPrivate = known?.isPrivate ?? false;
    if (cache.size >= MAX_ENTRIES) cache.clear();
    cache.set(key, { isPrivate, expires: now + TTL_MS });
    return isPrivate;
  } catch {
    // Deliberately fail closed and uncached; the page itself reports the database problem.
    return true;
  }
}
