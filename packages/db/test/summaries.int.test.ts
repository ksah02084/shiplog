import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import * as schema from '../src/schema';
import {
  buildPerson,
  buildPrSummary,
  buildPullRequest,
  buildRepo,
  buildRun,
  buildRunFeatureCluster,
  buildRunPersonStats,
  buildRunPersonWeekly,
  buildRunPr,
  buildRunPrCredit,
  buildRunRepoStats,
  resetDb,
  setupTestDb,
} from '../src/testing';
import {
  getCurrentSummaries,
  getMergedPrsNewestFirst,
  getNarrativePeople,
  getPersonNarrativeInput,
  getPrSummaryCache,
  getPrSummaryInputs,
  getRunClusters,
} from '../src/worker';
import {
  applyLlmPrKinds,
  setClusterNames,
  writeLlmCacheEntry,
  writePersonNarrative,
  writePrSummary,
} from '../src/write';

let db: Db;
beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const NOW = new Date('2026-03-01T00:00:00Z');
const PV = 'pr-summary@1';

async function seed() {
  const [repo] = await db.insert(schema.repos).values(buildRepo()).returning();
  const repoId = (repo as { id: number }).id;
  const [run] = await db
    .insert(schema.runs)
    .values(buildRun({ repoId, status: 'running', stage: 'summarizing' }))
    .returning();
  const runId = (run as { id: string }).id;
  const [ada] = await db.insert(schema.people).values(buildPerson()).returning();
  const [bot] = await db
    .insert(schema.people)
    .values(buildPerson({ kind: 'bot' }))
    .returning();
  const adaId = (ada as { id: number }).id;
  const botId = (bot as { id: number }).id;
  // 2026-01-05 is a Monday: PR 1 merged that day, PR 2 a week later, PR 3 by the bot.
  const merged = [
    [1, new Date('2026-01-07T10:00:00Z'), adaId],
    [2, new Date('2026-01-14T10:00:00Z'), adaId],
    [3, new Date('2026-01-14T11:00:00Z'), botId],
  ] as const;
  for (const [number, mergedAt, author] of merged) {
    await db.insert(schema.pullRequests).values(
      buildPullRequest({
        repoId,
        number,
        title: `PR ${number}`,
        mergedAt,
        authorPersonId: author,
      }),
    );
    await db
      .insert(schema.runPrs)
      .values(buildRunPr({ runId, prNumber: number, kind: 'other', kindSource: 'none' }));
    await db
      .insert(schema.runPrCredits)
      .values(buildRunPrCredit({ runId, prNumber: number, personId: author }));
  }
  await db.insert(schema.runPersonStats).values([
    buildRunPersonStats({ runId, personId: adaId, prsMerged: 2, prsByKind: { other: 2 } }),
    buildRunPersonStats({
      runId,
      personId: botId,
      isBot: true,
      prsMerged: 1,
      prsByKind: { other: 1 },
    }),
  ]);
  await db.insert(schema.runPersonWeekly).values([
    buildRunPersonWeekly({
      runId,
      personId: adaId,
      week: '2026-01-05',
      prsMerged: 1,
      prsMergedOther: 1,
    }),
    buildRunPersonWeekly({
      runId,
      personId: adaId,
      week: '2026-01-12',
      prsMerged: 1,
      prsMergedOther: 1,
    }),
    buildRunPersonWeekly({
      runId,
      personId: botId,
      week: '2026-01-12',
      prsMerged: 1,
      prsMergedOther: 1,
    }),
  ]);
  await db
    .insert(schema.runRepoStats)
    .values(buildRunRepoStats({ runId, prsMerged: 2, prsByKind: { other: 2 } }));
  await db.insert(schema.runFeatureClusters).values(
    buildRunFeatureCluster({
      runId,
      id: 1,
      personId: adaId,
      prNumbers: [1, 2],
      kindCounts: { other: 2 },
    }),
  );
  return { repoId, runId, adaId, botId };
}

describe('applyLlmPrKinds', () => {
  test('moves run_prs and every kind-dependent aggregate together, once', async () => {
    const { runId, adaId, botId } = await seed();
    const kinds = (over: Record<string, number>) => ({
      feat: 0,
      fix: 0,
      refactor: 0,
      perf: 0,
      test: 0,
      docs: 0,
      chore: 0,
      other: 0,
      ...over,
    });
    const changes = [
      { prNumber: 1, kind: 'feat' },
      { prNumber: 2, kind: 'fix' },
      { prNumber: 3, kind: 'chore' },
    ];
    expect(await applyLlmPrKinds(db, runId, changes)).toBe(3);

    const prs = await db.select().from(schema.runPrs).where(eq(schema.runPrs.runId, runId));
    expect(Object.fromEntries(prs.map((p) => [p.prNumber, [p.kind, p.kindSource]]))).toEqual({
      1: ['feat', 'llm'],
      2: ['fix', 'llm'],
      3: ['chore', 'llm'],
    });
    const stats = await db
      .select()
      .from(schema.runPersonStats)
      .where(eq(schema.runPersonStats.runId, runId));
    expect(stats.find((s) => s.personId === adaId)?.prsByKind).toEqual(kinds({ feat: 1, fix: 1 }));
    expect(stats.find((s) => s.personId === botId)?.prsByKind).toEqual(kinds({ chore: 1 }));
    const weekly = await db
      .select()
      .from(schema.runPersonWeekly)
      .where(eq(schema.runPersonWeekly.runId, runId));
    const week = (personId: number, w: string) =>
      weekly.find((r) => r.personId === personId && r.week === w);
    expect(week(adaId, '2026-01-05')).toMatchObject({ prsMergedOther: 0, prsMergedFeat: 1 });
    expect(week(adaId, '2026-01-12')).toMatchObject({ prsMergedOther: 0, prsMergedFix: 1 });
    expect(week(botId, '2026-01-12')).toMatchObject({ prsMergedOther: 0, prsMergedChore: 1 });
    // The bot's PR is not part of the repository totals.
    const [repoStats] = await db
      .select()
      .from(schema.runRepoStats)
      .where(eq(schema.runRepoStats.runId, runId));
    expect(repoStats?.prsByKind).toEqual(kinds({ feat: 1, fix: 1 }));
    const [cluster] = await db
      .select()
      .from(schema.runFeatureClusters)
      .where(eq(schema.runFeatureClusters.runId, runId));
    expect(cluster?.kindCounts).toEqual({ feat: 1, fix: 1 });

    // Idempotent: nothing is left at `none`, so nothing moves twice.
    expect(await applyLlmPrKinds(db, runId, changes)).toBe(0);
    const again = await db
      .select()
      .from(schema.runPersonStats)
      .where(
        and(eq(schema.runPersonStats.runId, runId), eq(schema.runPersonStats.personId, adaId)),
      );
    expect(again[0]?.prsByKind).toEqual(kinds({ feat: 1, fix: 1 }));
  });

  test('ignores "other" and PRs whose kind came from the title or labels', async () => {
    const { runId } = await seed();
    await db
      .update(schema.runPrs)
      .set({ kind: 'fix', kindSource: 'label' })
      .where(and(eq(schema.runPrs.runId, runId), eq(schema.runPrs.prNumber, 2)));
    const changes = [
      { prNumber: 1, kind: 'other' },
      { prNumber: 2, kind: 'feat' },
    ];
    expect(await applyLlmPrKinds(db, runId, changes)).toBe(0);
    const prs = await db.select().from(schema.runPrs).where(eq(schema.runPrs.runId, runId));
    expect(prs.find((p) => p.prNumber === 2)).toMatchObject({ kind: 'fix', kindSource: 'label' });
    expect(prs.find((p) => p.prNumber === 1)).toMatchObject({ kind: 'other', kindSource: 'none' });
  });
});

describe('summary storage and lookups', () => {
  const row = (
    repoId: number,
    prNumber: number,
    over: Partial<Parameters<typeof writePrSummary>[1]> = {},
  ) => ({
    repoId,
    prNumber,
    promptVersion: PV,
    provider: 'anthropic',
    model: 'm1',
    inputHash: 'h1',
    status: 'ok' as const,
    output: { one_line: 'One.', kind: 'feat', areas: ['core'] },
    inputTokens: 5,
    outputTokens: 3,
    now: NOW,
    ...over,
  });

  test('a summary is replaced per (PR, prompt version, model); other models and versions coexist', async () => {
    const { repoId } = await seed();
    await writePrSummary(db, row(repoId, 1));
    await writePrSummary(
      db,
      row(repoId, 1, { inputHash: 'h2', output: { one_line: 'Two.', kind: 'fix', areas: [] } }),
    );
    await writePrSummary(
      db,
      row(repoId, 1, { model: 'm2', status: 'invalid', output: null, servedModel: 'm2-served' }),
    );
    await writePrSummary(db, row(repoId, 1, { promptVersion: 'pr-summary@0' }));
    const all = await db
      .select()
      .from(schema.prSummaries)
      .where(eq(schema.prSummaries.repoId, repoId));
    expect(all).toHaveLength(3);
    expect(all.find((r) => r.model === 'm2')?.servedModel).toBe('m2-served');
    expect(all.find((r) => r.model === 'm1' && r.promptVersion === PV)?.servedModel).toBeNull();

    const cache = await getPrSummaryCache(db, {
      repoId,
      promptVersion: PV,
      model: 'm1',
      numbers: [1, 2],
    });
    expect([...cache]).toEqual([[1, { inputHash: 'h2', status: 'ok' }]]);
    // Readers take the newest ok summary of the current version, whatever model wrote it.
    const current = await getCurrentSummaries(db, { repoId, promptVersion: PV, numbers: [1, 2] });
    expect([...current]).toEqual([[1, { oneLine: 'Two.', kind: 'fix', areas: [] }]]);
  });

  test('a malformed stored output is skipped, not thrown', async () => {
    const { repoId } = await seed();
    await db
      .insert(schema.prSummaries)
      .values(buildPrSummary({ repoId, prNumber: 1, output: { nope: true } }));
    expect((await getCurrentSummaries(db, { repoId, promptVersion: PV, numbers: [1] })).size).toBe(
      0,
    );
  });

  test('merged PRs come newest first; inputs carry files, commit headlines and issue titles', async () => {
    const { repoId, runId } = await seed();
    // PR 3 is credited only to a bot: it is not queued for a summary.
    expect((await getMergedPrsNewestFirst(db, { runId, repoId })).map((p) => p.number)).toEqual([
      2, 1,
    ]);
    await db.insert(schema.prFiles).values([
      { repoId, prNumber: 1, path: 'a.ts', additions: 1, deletions: 0 },
      { repoId, prNumber: 1, path: 'b.ts', additions: 9, deletions: 9 },
    ]);
    await db.insert(schema.prCommits).values({
      repoId,
      prNumber: 1,
      sha: 'a'.repeat(40),
      authorUserIds: [],
      messageHeadline: 'first commit',
    });
    await db.insert(schema.issues).values({
      repoId,
      number: 50,
      ghId: 50,
      title: 'Crash on import',
      state: 'closed',
      createdAt: NOW,
      updatedAtGh: NOW,
      commentCount: 0,
      reactionCount: 0,
      participantCount: 1,
    });
    await db.insert(schema.prIssueLinks).values({ repoId, prNumber: 1, issueNumber: 50 });
    const [input] = await getPrSummaryInputs(db, { repoId, numbers: [1] });
    expect(input).toMatchObject({
      number: 1,
      title: 'PR 1',
      files: [{ path: 'b.ts' }, { path: 'a.ts' }],
      commitHeadlines: ['first commit'],
      issueTitles: ['Crash on import'],
    });
  });
});

describe('narrative lookups and writes', () => {
  test('people need enough summarized credited PRs; bots are left out; the input lists the citable set', async () => {
    const { repoId, runId, adaId } = await seed();
    for (const n of [1, 2, 3])
      await db.insert(schema.prSummaries).values(
        buildPrSummary({
          repoId,
          prNumber: n,
          output: { one_line: `Did ${n}`, kind: 'feat', areas: [] },
        }),
      );
    const people = await getNarrativePeople(db, { runId, repoId, promptVersion: PV, minPrs: 2 });
    expect(people).toEqual([{ personId: adaId, summarizedPrs: 2 }]);
    expect(await getNarrativePeople(db, { runId, repoId, promptVersion: PV, minPrs: 3 })).toEqual(
      [],
    );

    const input = await getPersonNarrativeInput(db, {
      runId,
      repoId,
      personId: adaId,
      promptVersion: PV,
      limit: 150,
    });
    expect(input?.creditedPrs.sort()).toEqual([1, 2]);
    expect(input?.summarized.map((p) => p.number)).toEqual([2, 1]);
    expect(input?.stats).toMatchObject({ prsMerged: 2, prsByKind: { other: 2 } });
    // Only summaries of the current prompt version count.
    await db.update(schema.prSummaries).set({ promptVersion: 'pr-summary@0' });
    expect(await getNarrativePeople(db, { runId, repoId, promptVersion: PV, minPrs: 1 })).toEqual(
      [],
    );
  });

  test('narratives and cache entries upsert; clusters are renamed from the model', async () => {
    const { repoId, runId, adaId } = await seed();
    const narrative = (text: string) => ({
      personId: adaId,
      llmCacheKey: 'k',
      promptVersion: 'person-narrative@1',
      provider: 'anthropic',
      model: 'm',
      servedModel: 'fallback-model',
      narrative: { headline: { text, prs: [1] }, themes: [], notable: [] },
      claimsTotal: 1,
      claimsDropped: 0,
      now: NOW,
    });
    await writePersonNarrative(db, runId, narrative('first'));
    await writePersonNarrative(db, runId, narrative('second'));
    const rows = await db
      .select()
      .from(schema.runPersonNarratives)
      .where(eq(schema.runPersonNarratives.runId, runId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.narrative).toMatchObject({ headline: { text: 'second' } });
    expect(rows[0]?.servedModel).toBe('fallback-model');

    const cache = {
      cacheKey: 'ck',
      purpose: 'cluster_name' as const,
      repoId,
      subject: 'cluster:a|b',
      promptVersion: 'cluster-name@1',
      provider: 'anthropic',
      model: 'm',
      inputHash: 'h',
      status: 'ok' as const,
      output: { name: 'A' },
      inputTokens: 1,
      outputTokens: 1,
      now: NOW,
    };
    await writeLlmCacheEntry(db, cache);
    await writeLlmCacheEntry(db, { ...cache, output: { name: 'B' } });
    const stored = await db.select().from(schema.llmCache);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.output).toEqual({ name: 'B' });

    await setClusterNames(db, runId, [{ id: 1, name: 'Importer work' }]);
    const [cluster] = await getRunClusters(db, runId);
    expect(cluster).toMatchObject({
      id: 1,
      name: 'Importer work',
      nameSource: 'llm',
      prNumbers: [1, 2],
    });
  });
});
