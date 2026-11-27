import { closeDb, type Db } from '@shiplog/db';
import {
  DEMO_PRIVATE_NAME,
  resetDb,
  seedDemo,
  setRepoPrivacy,
  setupTestDb,
} from '@shiplog/db/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

// The proxy's question "is this request for a private repository" (ARCHITECTURE 10): answered from
// the database, cached briefly, and answered "yes" when the database cannot answer.

let db: Db;
let isPrivateRepoPath: typeof import('./private-repos').isPrivateRepoPath;
const globalForDb = globalThis as typeof globalThis & { __shiplogDb?: Db };

beforeAll(async () => {
  db = await setupTestDb();
  await resetDb(db);
  await seedDemo(db);
  vi.stubEnv('DATABASE_URL', process.env.TEST_DATABASE_URL ?? '');
  vi.stubEnv('APP_BASE_URL', 'http://localhost:3000');
  ({ isPrivateRepoPath } = await import('./private-repos'));
}, 60_000);
afterAll(async () => {
  await closeDb(db);
  if (globalForDb.__shiplogDb) await closeDb(globalForDb.__shiplogDb);
  globalForDb.__shiplogDb = undefined;
  vi.unstubAllEnvs();
});

describe('isPrivateRepoPath', () => {
  test('is true for every page and image of a private repository, under any name casing', async () => {
    for (const path of [
      `/r/demo/${DEMO_PRIVATE_NAME}`,
      `/r/DEMO/${DEMO_PRIVATE_NAME.toUpperCase()}/people/ada-l`,
      `/r/demo/${DEMO_PRIVATE_NAME}/opengraph-image`,
      `/u/ada-l/r/demo/${DEMO_PRIVATE_NAME}`,
      `/u/ada-l/r/demo/${DEMO_PRIVATE_NAME}/opengraph-image`,
    ]) {
      expect(await isPrivateRepoPath(path), path).toBe(true);
    }
  });

  test('is false for public repositories, unknown ones and paths of no repository', async () => {
    for (const path of [
      '/r/demo/shiplog-demo',
      '/r/demo/shiplog-demo-legacy',
      '/u/ada-l/r/demo/shiplog-docs',
      '/r/nobody/nothing',
      '/u/ada-l',
      '/methodology',
      '/',
      '/r/demo/100%',
    ]) {
      expect(await isPrivateRepoPath(path), path).toBe(false);
    }
  });

  test('remembers an answer briefly, then asks again', async () => {
    const path = '/r/demo/shiplog-docs';
    const start = Date.now() + 10_000_000;
    expect(await isPrivateRepoPath(path, start)).toBe(false);
    await setRepoPrivacy(db, 'shiplog-docs', true);
    try {
      // Within the window the old answer stands; after it, the new one.
      expect(await isPrivateRepoPath(path, start + 5_000)).toBe(false);
      expect(await isPrivateRepoPath(path, start + 31_000)).toBe(true);
    } finally {
      await setRepoPrivacy(db, 'shiplog-docs', false);
    }
    expect(await isPrivateRepoPath(path, start + 100_000)).toBe(false);
  });

  test('fails closed when the database cannot answer, and does not remember that', async () => {
    const real = globalForDb.__shiplogDb;
    // A pool pointed at nothing: the lookup throws.
    const { createDb } = await import('@shiplog/db');
    globalForDb.__shiplogDb = createDb('postgres://x:x@127.0.0.1:1/x', { max: 1 });
    try {
      expect(await isPrivateRepoPath('/r/demo/never-asked-before', Date.now())).toBe(true);
    } finally {
      await closeDb(globalForDb.__shiplogDb);
      globalForDb.__shiplogDb = real;
    }
    expect(await isPrivateRepoPath('/r/demo/never-asked-before', Date.now())).toBe(false);
  });
});
