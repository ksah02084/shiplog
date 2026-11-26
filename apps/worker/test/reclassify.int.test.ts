// Bumping `CLASSIFIER_VERSION` reclassifies the stored `file_changes` before aggregation
// (ROADMAP Task 16, ARCHITECTURE §6). The classifier version the worker sees is switchable here;
// the stored classes are corrupted to stand for what an older rule set would have written, and an
// incremental run must put back exactly what a scan under the current rules writes.

import { closeDb, type Db } from '@shiplog/db';
import * as schema from '@shiplog/db/schema';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import type { FixtureRepo } from '@shiplog/git/testing';
import { createFakeGithubApi } from '@shiplog/github/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { ACME_REPO, acmeGithubData, buildAcme } from './helpers/acme';
import { createTestEnv, type TestEnv } from './helpers/env';
import { analyze, mutableClock } from './helpers/incremental';
import { readRunTablesForGolden } from './helpers/run-tables';

const rules = vi.hoisted(() => ({ classifier: 1, sweep: 1 }));

vi.mock('@shiplog/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shiplog/core')>();
  return {
    ...actual,
    get CLASSIFIER_VERSION() {
      return rules.classifier;
    },
    get SWEEP_VERSION() {
      return rules.sweep;
    },
  };
});

let db: Db;
let env: TestEnv | null = null;
let repo: FixtureRepo | null = null;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await closeDb(db);
});
afterEach(async () => {
  rules.classifier = 1;
  rules.sweep = 1;
  await env?.close();
  env = null;
  await repo?.dispose();
  repo = null;
});

async function classes(): Promise<string> {
  const rows = await db
    .select({
      sha: schema.fileChanges.sha,
      path: schema.fileChanges.path,
      fileClass: schema.fileChanges.fileClass,
      isOutlier: schema.fileChanges.isOutlier,
      version: schema.fileChanges.classifierVersion,
    })
    .from(schema.fileChanges)
    .orderBy(schema.fileChanges.sha, schema.fileChanges.path);
  return JSON.stringify(rows);
}

async function liveRun(): Promise<string> {
  const [row] = await db.select().from(schema.repos);
  return row?.currentRunId ?? '';
}

describe.each([
  ['CLASSIFIER_VERSION', 'classifier'],
  ['SWEEP_VERSION', 'sweep'],
] as const)('bumping %s', (_label, which) => {
  test('reclassifies the stored facts before aggregation, so the new run equals the old one', async () => {
    await resetDb(db);
    repo = await buildAcme();
    const clock = mutableClock(new Date('2026-03-01T12:00:00Z'));
    env = await createTestEnv({ db, github: createFakeGithubApi(acmeGithubData(repo)), clock });
    await env.serve(repo, ACME_REPO.owner, ACME_REPO.name);
    await analyze(env.deps, ACME_REPO);
    const firstRun = await liveRun();
    const expected = await classes();
    expect(JSON.parse(expected).every((r: { version: number }) => r.version === 1)).toBe(true);

    // What an older rule set left behind: docs read as source, a sweep that is none, outliers.
    await db.execute(
      sql`update file_changes set file_class = 'source', is_outlier = true where file_class = 'docs'`,
    );
    await db.execute(
      sql`update commits set is_sweep = true, sweep_reason = 'shape' where sha in (select sha from commits limit 2)`,
    );
    expect(await classes()).not.toBe(expected);

    rules[which] = 2;
    clock.set(new Date('2026-03-02T12:00:00Z'));
    const second = await analyze(env.deps, ACME_REPO);

    expect(second.kind).toBe('incremental');
    const after = JSON.parse(await classes()) as { version: number }[];
    // Every class is what a scan writes, and every row carries the version now in force.
    const restored = after.map((r) => ({ ...r, version: 1 }));
    expect(JSON.stringify(restored)).toBe(expected);
    expect(after.every((r) => r.version === (which === 'classifier' ? 2 : 1))).toBe(true);
    const [repoRow] = await db.select().from(schema.repos);
    expect(which === 'classifier' ? repoRow?.classifierVersion : repoRow?.sweepVersion).toBe(2);
    // Aggregation ran on the reclassified facts: the run tables are the first run's.
    expect(await readRunTablesForGolden(db, await liveRun())).toEqual(
      await readRunTablesForGolden(db, firstRun),
    );
    const sweeps = await db.select().from(schema.commits).where(eq(schema.commits.isSweep, true));
    expect(sweeps).toHaveLength(0);
  });

  test('without a version change the stored facts are not touched', async () => {
    await resetDb(db);
    repo = await buildAcme();
    const clock = mutableClock(new Date('2026-03-01T12:00:00Z'));
    env = await createTestEnv({ db, github: createFakeGithubApi(acmeGithubData(repo)), clock });
    await env.serve(repo, ACME_REPO.owner, ACME_REPO.name);
    await analyze(env.deps, ACME_REPO);
    await db.execute(sql`update file_changes set file_class = 'source' where file_class = 'docs'`);
    const corrupted = await classes();
    clock.set(new Date('2026-03-02T12:00:00Z'));

    await analyze(env.deps, ACME_REPO);

    // Nothing in HEAD's classification context changed, so nothing is reclassified.
    expect(await classes()).toBe(corrupted);
  });
});
