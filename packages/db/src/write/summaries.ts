import {
  computePrActivity,
  countMergedPrsByKind,
  createActivityTracker,
  createPersonWeekly,
  getOrCreate,
  kindCountsOf,
  type PrKind,
} from '@shiplog/core';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../client';
import {
  llmCache,
  prSummaries,
  runFeatureClusters,
  runPersonNarratives,
  runPersonStats,
  runPrCredits,
  runPrs,
  runRepoStats,
} from '../schema';

type LlmStatus = 'ok' | 'invalid' | 'refused' | 'error';

export interface PrSummaryWrite {
  repoId: number;
  prNumber: number;
  promptVersion: string;
  provider: string;
  model: string;
  /** The model that answered, when it is not `model`. */
  servedModel?: string | null;
  inputHash: string;
  status: LlmStatus;
  output: unknown;
  inputTokens: number;
  outputTokens: number;
  now: Date;
}

/** Stores a PR summary, replacing an older one for the same (PR, prompt version, model). */
export async function writePrSummary(db: Db, row: PrSummaryWrite): Promise<void> {
  const values = {
    repoId: row.repoId,
    prNumber: row.prNumber,
    promptVersion: row.promptVersion,
    provider: row.provider,
    model: row.model,
    servedModel: row.servedModel ?? null,
    inputHash: row.inputHash,
    status: row.status,
    output: row.output,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    createdAt: row.now,
  };
  await db
    .insert(prSummaries)
    .values(values)
    .onConflictDoUpdate({
      target: [
        prSummaries.repoId,
        prSummaries.prNumber,
        prSummaries.promptVersion,
        prSummaries.model,
      ],
      set: {
        provider: values.provider,
        servedModel: values.servedModel,
        inputHash: values.inputHash,
        status: values.status,
        output: values.output,
        inputTokens: values.inputTokens,
        outputTokens: values.outputTokens,
        createdAt: values.createdAt,
      },
    });
}

export interface LlmCacheWrite {
  cacheKey: string;
  purpose: 'person_narrative' | 'cluster_name';
  repoId: number;
  subject: string;
  promptVersion: string;
  provider: string;
  model: string;
  servedModel?: string | null;
  inputHash: string;
  status: LlmStatus;
  output: unknown;
  inputTokens: number;
  outputTokens: number;
  now: Date;
}

/** Stores a narrative or cluster-name result under its cache key (`llm_cache`, worker only). */
export async function writeLlmCacheEntry(db: Db, row: LlmCacheWrite): Promise<void> {
  const { now, servedModel, ...rest } = row;
  await db
    .insert(llmCache)
    .values({ ...rest, servedModel: servedModel ?? null, createdAt: now })
    .onConflictDoUpdate({
      target: llmCache.cacheKey,
      set: {
        status: row.status,
        output: row.output,
        provider: row.provider,
        model: row.model,
        servedModel: servedModel ?? null,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        createdAt: now,
      },
    });
}

export interface PersonNarrativeWrite {
  personId: number;
  llmCacheKey: string;
  promptVersion: string;
  provider: string;
  model: string;
  servedModel?: string | null;
  narrative: unknown;
  claimsTotal: number;
  claimsDropped: number;
  now: Date;
}

/** One person's validated narrative for the run; a re-run replaces it. */
export async function writePersonNarrative(
  db: Db,
  runId: string,
  row: PersonNarrativeWrite,
): Promise<void> {
  const { now, servedModel, ...rest } = row;
  const values = { runId, ...rest, servedModel: servedModel ?? null, generatedAt: now };
  await db
    .insert(runPersonNarratives)
    .values(values)
    .onConflictDoUpdate({
      target: [runPersonNarratives.runId, runPersonNarratives.personId],
      set: {
        llmCacheKey: values.llmCacheKey,
        promptVersion: values.promptVersion,
        provider: values.provider,
        model: values.model,
        servedModel: values.servedModel,
        narrative: values.narrative,
        claimsTotal: values.claimsTotal,
        claimsDropped: values.claimsDropped,
        generatedAt: values.generatedAt,
      },
    });
}

/** Names clusters from the model (`name_source = 'llm'`). */
export async function setClusterNames(
  db: Db,
  runId: string,
  names: readonly { id: number; name: string }[],
): Promise<void> {
  for (const { id, name } of names) {
    await db
      .update(runFeatureClusters)
      .set({ name, nameSource: 'llm' })
      .where(and(eq(runFeatureClusters.runId, runId), eq(runFeatureClusters.id, id)));
  }
}

export interface LlmPrKind {
  prNumber: number;
  kind: string;
}

/**
 * Applies the LLM fallback to PR kinds (METRICS §4.2). PRs still at `kind_source = 'none'` take the
 * summary's kind and become `kind_source = 'llm'`; the rows are claimed with one
 * `UPDATE ... WHERE kind_source = 'none' RETURNING`, so a concurrent or repeated call changes each
 * PR once. A summary kind of `other` changes nothing.
 *
 * The kind-dependent aggregates `aggregating` wrote earlier are then recomputed from `run_prs`,
 * `run_pr_credits` and the merge dates with the same core functions it uses (`computePrActivity`,
 * `countMergedPrsByKind`, `kindCountsOf`), in the same transaction: per-person kind totals and
 * weekly kind counts of every person credited on a changed PR, the repository kind totals, and the
 * kind counts of every cluster that lists a changed PR. Returns the number of PRs changed.
 */
export async function applyLlmPrKinds(
  db: Db,
  runId: string,
  changes: readonly LlmPrKind[],
): Promise<number> {
  const wanted = changes.filter((c) => c.kind !== 'other');
  if (wanted.length === 0) return 0;
  return db.transaction(async (tx) => {
    const claimed = new Set<number>();
    for (const change of wanted) {
      const rows = await tx
        .update(runPrs)
        .set({ kind: change.kind as never, kindSource: 'llm' })
        .where(
          and(
            eq(runPrs.runId, runId),
            eq(runPrs.prNumber, change.prNumber),
            eq(runPrs.kindSource, 'none'),
          ),
        )
        .returning({ prNumber: runPrs.prNumber });
      for (const row of rows) claimed.add(row.prNumber);
    }
    if (claimed.size === 0) return 0;
    await recomputeKindAggregates(tx, runId, claimed);
    return claimed.size;
  });
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const WEEKLY_KIND_COLUMNS = [
  ['prsMergedFeat', 'prs_merged_feat'],
  ['prsMergedFix', 'prs_merged_fix'],
  ['prsMergedRefactor', 'prs_merged_refactor'],
  ['prsMergedPerf', 'prs_merged_perf'],
  ['prsMergedTest', 'prs_merged_test'],
  ['prsMergedDocs', 'prs_merged_docs'],
  ['prsMergedChore', 'prs_merged_chore'],
  ['prsMergedOther', 'prs_merged_other'],
] as const;

async function recomputeKindAggregates(
  tx: Tx,
  runId: string,
  changed: ReadonlySet<number>,
): Promise<void> {
  // Merged PRs of the run with their kind and credited persons, as `aggregating` saw them.
  const merged = await tx.execute<{ number: number; kind: PrKind; merged_ms: number }>(sql`
    SELECT rp.pr_number::int AS number, rp.kind::text AS kind,
           (extract(epoch FROM pr.merged_at) * 1000)::float8 AS merged_ms
    FROM run_prs rp
    JOIN runs r ON r.id = rp.run_id
    JOIN pull_requests pr ON pr.repo_id = r.repo_id AND pr.number = rp.pr_number
    WHERE rp.run_id = ${runId} AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
  `);
  const credits = await tx
    .select({
      prNumber: runPrCredits.prNumber,
      personId: runPrCredits.personId,
      isBot: runPersonStats.isBot,
    })
    .from(runPrCredits)
    .innerJoin(
      runPersonStats,
      and(
        eq(runPersonStats.runId, runPrCredits.runId),
        eq(runPersonStats.personId, runPrCredits.personId),
      ),
    )
    .where(eq(runPrCredits.runId, runId));
  const creditsByPr = new Map<number, number[]>();
  const bots = new Set<number>();
  for (const credit of credits) {
    getOrCreate(creditsByPr, credit.prNumber, () => []).push(credit.personId);
    if (credit.isBot) bots.add(credit.personId);
  }
  const isBot = (personId: number) => bots.has(personId);

  const weekly = createPersonWeekly();
  const totals = computePrActivity(
    merged.map((pr) => ({
      number: pr.number,
      authorPersonId: null,
      kind: pr.kind,
      createdAt: Number(pr.merged_ms),
      mergedAt: Number(pr.merged_ms),
      firstResponseAt: null,
      firstResponderPersonId: null,
    })),
    creditsByPr,
    { weekly, activity: createActivityTracker() },
  );

  const affected = new Set([...changed].flatMap((n) => creditsByPr.get(n) ?? []));
  for (const personId of affected) {
    const entry = totals.get(personId);
    if (!entry) continue;
    await tx
      .update(runPersonStats)
      .set({ prsByKind: entry.prsByKind })
      .where(and(eq(runPersonStats.runId, runId), eq(runPersonStats.personId, personId)));
  }
  for (const row of weekly.rows()) {
    if (!affected.has(row.personId)) continue;
    const set = sql.join(
      WEEKLY_KIND_COLUMNS.map(([field, column]) => sql`${sql.identifier(column)} = ${row[field]}`),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE run_person_weekly SET ${set}
      WHERE run_id = ${runId} AND person_id = ${row.personId} AND week = ${row.week}::date
    `);
  }

  const { prsByKind } = countMergedPrsByKind(
    merged.map((pr) => ({ kind: pr.kind, credits: creditsByPr.get(pr.number) ?? [] })),
    isBot,
  );
  await tx.update(runRepoStats).set({ prsByKind }).where(eq(runRepoStats.runId, runId));

  const kindOf = new Map(merged.map((pr) => [pr.number, pr.kind]));
  const clusters = await tx
    .select({ id: runFeatureClusters.id, prNumbers: runFeatureClusters.prNumbers })
    .from(runFeatureClusters)
    .where(eq(runFeatureClusters.runId, runId));
  for (const cluster of clusters) {
    if (!cluster.prNumbers.some((n) => changed.has(n))) continue;
    const kindCounts = kindCountsOf(
      cluster.prNumbers.map((n) => ({ kind: kindOf.get(n) ?? 'other' })),
    );
    await tx
      .update(runFeatureClusters)
      .set({ kindCounts })
      .where(and(eq(runFeatureClusters.runId, runId), eq(runFeatureClusters.id, cluster.id)));
  }
}
