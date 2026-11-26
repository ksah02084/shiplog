import {
  type AggregateCommit,
  type AreaRow,
  type AreaWeeklyRow,
  addRepoWeeklyEvents,
  buildAllFeatureClusters,
  buildAreaRows,
  buildLineage,
  buildPersonStatsRows,
  buildPrFacts,
  buildRepoStatsRow,
  type CommitAggregates,
  type CommitAggregator,
  type CreditedClusterPr,
  computeCredits,
  computeIssueCredits,
  computePrActivity,
  computeRevertedShas,
  computeReviewMetrics,
  contributorsByWeek,
  createActivityTracker,
  createCommitAggregator,
  createPersonWeekly,
  createRepoWeekly,
  emptyClassCounts,
  type FeatureClusterRow,
  getOrCreate,
  type IssueCredit,
  type IssueTotals,
  isoWeekStartMs,
  landingCredits,
  type PersonId,
  type PersonStatsRow,
  type PersonWeekly,
  type PersonWeeklyRow,
  type PrAreas,
  type PrFact,
  type RepoStatsRow,
  type RepoWeekly,
  type RepoWeeklyRow,
  type RunWarning,
  summarizePrFiles,
  weekKey,
  weeklyAreaIds,
} from '@shiplog/core';
import {
  getClosingIssueLinks,
  getCommitOrders,
  getIssues,
  getPersonKinds,
  getPrCreditEvidence,
  getPullRequests,
  getRenameEvents,
  getRevertEdges,
  getReviewPairs,
  type PullRequestRow,
  streamCommits,
  streamPrFiles,
} from '@shiplog/db/worker';
import {
  deleteRunAggregates,
  writeRunAreaPersonStats,
  writeRunAreaPersonWeekly,
  writeRunAreas,
  writeRunFeatureClusters,
  writeRunFiles,
  writeRunPersonStats,
  writeRunPersonWeekly,
  writeRunPrCredits,
  writeRunPrs,
  writeRunRepoStats,
  writeRunRepoWeekly,
} from '@shiplog/db/write';
import type { StageContext, StageFn } from '../pipeline/types';
import { type HeadSnapshot, readHeadSnapshot } from './head-snapshot';
import { repoDirFor, requireHeadSha, requireRepo } from './support';

export interface AggregationLimits {
  /**
   * Safety guard on `run_area_person_weekly`: rows beyond it are dropped. The weekly area policy
   * (`weeklyAreaIds`) bounds the table by design, so this only triggers on pathological input.
   */
  areaWeeklyRowCap: number;
}

export const DEFAULT_AGGREGATION_LIMITS: AggregationLimits = { areaWeeklyRowCap: 5_000_000 };

/** Weekly rows are buffered and written in primary-key order in bursts of about this many. */
const AREA_WEEKLY_FLUSH_ROWS = 100_000;

type PersonKinds = Map<PersonId, 'user' | 'bot' | 'unlinked'>;

const isMerged = (pr: PullRequestRow): boolean => pr.state === 'merged' && pr.mergedAt !== null;

const byPersonAreaWeek = (a: AreaWeeklyRow, b: AreaWeeklyRow): number =>
  a.personId - b.personId || a.areaId - b.areaId || a.week - b.week;

/**
 * Writes the per-area weekly rows. Weeks complete one at a time, but the table's key starts with
 * (person, area), so writing a week at a time scatters inserts over the whole index. Rows are
 * therefore buffered over many weeks and written sorted by key, as one COPY per burst. Enforces the
 * safety cap: rows beyond it are dropped and `isTruncated` reports it.
 */
export function createAreaWeeklyWriter(ctx: StageContext, limits: AggregationLimits) {
  const { db } = ctx.deps;
  let buffer: AreaWeeklyRow[] = [];
  let written = 0;
  let isTruncated = false;

  async function flush(): Promise<void> {
    if (buffer.length === 0) return;
    const rows = buffer.sort(byPersonAreaWeek);
    buffer = [];
    const room = Math.max(0, limits.areaWeeklyRowCap - written);
    if (rows.length > room) {
      isTruncated = true;
      rows.length = room;
    }
    const weekKeys = new Map<number, string>();
    await writeRunAreaPersonWeekly(
      db,
      ctx.run.id,
      rows.map((row) => ({
        areaId: row.areaId,
        personId: row.personId,
        week: getOrCreate(weekKeys, row.week, () => weekKey(row.week)),
        commits: row.commits,
        prsMerged: row.prsMerged,
        linesAddedEffective: row.linesAddedEffective,
        linesDeletedEffective: row.linesDeletedEffective,
      })),
    );
    written += rows.length;
  }

  return {
    isTruncated: () => isTruncated,
    async write(rows: readonly AreaWeeklyRow[]): Promise<void> {
      for (const row of rows) buffer.push(row);
      if (buffer.length >= AREA_WEEKLY_FLUSH_ROWS) await flush();
    },
    flush,
  };
}

/** Streams the commits through the aggregator, releasing finished weeks of per-area rows. */
async function aggregateCommits(
  ctx: StageContext,
  input: {
    aggregator: CommitAggregator;
    landing: ReturnType<typeof landingCredits>;
    /** Commit order for lineage (`committed_at`), see `getCommitOrders`. */
    orders: ReadonlyMap<string, number>;
    writeWeekly(rows: readonly AreaWeeklyRow[]): Promise<void>;
  },
): Promise<void> {
  let done = 0;
  for await (const page of streamCommits(ctx.deps.db, { repoId: requireRepo(ctx).id })) {
    ctx.signal.throwIfAborted();
    let lastAt = 0;
    for (const commit of page) {
      done += 1;
      lastAt = commit.authoredAt.getTime();
      const next: AggregateCommit = {
        sha: commit.sha,
        order: input.orders.get(commit.sha) ?? done,
        authoredAt: lastAt,
        isSweep: commit.isSweep,
        prNumber: commit.prNumber,
        credits: computeCredits(
          { sha: commit.sha, subject: commit.subject, authors: commit.authorPersonIds },
          input.landing,
        ),
        files: commit.files,
      };
      input.aggregator.add(next);
    }
    // Commits arrive in time order, so weeks before the last commit's week are complete.
    await input.writeWeekly(input.aggregator.drainAreaWeekly(isoWeekStartMs(lastAt)));
    await ctx.progress({ done, total: null, label: 'Aggregating commits' });
  }
  await input.writeWeekly(input.aggregator.drainAreaWeekly(null));
}

interface PrInputs {
  prs: PullRequestRow[];
  merged: PullRequestRow[];
  facts: PrFact[];
  factOf: ReadonlyMap<number, PrFact>;
  areas: Map<number, PrAreas>;
  creditsByPr: Map<number, PersonId[]>;
}

/** Pull requests bounded by the run's GitHub sync, with kinds, credits and areas (METRICS §2.4, §4, §8.4). */
async function readPrInputs(ctx: StageContext, snapshot: HeadSnapshot): Promise<PrInputs> {
  const { db } = ctx.deps;
  const repoId = requireRepo(ctx).id;
  const syncedAt = ctx.run.githubSyncedAt;
  const prs = await getPullRequests(db, { repoId, syncedAt });
  const facts = buildPrFacts(prs, await getPrCreditEvidence(db, { repoId, syncedAt }));
  const areas = new Map<number, PrAreas>();
  const { tree, moduleAreaOf, classOf } = snapshot;
  for await (const { prNumber, files } of streamPrFiles(db, { repoId, syncedAt })) {
    const moduleOf = (areaId: number) => moduleAreaOf[areaId] ?? 0;
    areas.set(prNumber, summarizePrFiles(files, { tree, moduleAreaOf: moduleOf, classOf }));
  }
  return {
    prs,
    merged: prs.filter(isMerged),
    facts,
    factOf: new Map(facts.map((fact) => [fact.number, fact])),
    areas,
    creditsByPr: new Map(
      facts.map((fact) => [fact.number, fact.credits.map((credit) => credit.personId)]),
    ),
  };
}

/** Review and issue events feed the weekly rollup and tenure; returns issue totals per person. */
function recordReviewAndIssueEvents(
  sinks: { weekly: PersonWeekly; activity: ReturnType<typeof createActivityTracker> },
  reviewEvents: ReturnType<typeof computeReviewMetrics>['events'],
  issueCredits: readonly IssueCredit[],
): Map<PersonId, IssueTotals> {
  for (const event of reviewEvents) {
    const field = event.kind === 'substantive' ? 'reviewsSubstantive' : 'reviewsApprovalOnly';
    sinks.weekly.add(event.personId, event.at, field, 1);
    sinks.activity.record(event.personId, event.at);
  }
  const totals = new Map<PersonId, IssueTotals>();
  for (const credit of issueCredits) {
    sinks.weekly.add(credit.personId, credit.mergedAt, 'issuesClosed', 1);
    sinks.weekly.add(credit.personId, credit.mergedAt, 'issuesClosedWeighted', credit.weight);
    sinks.activity.record(credit.personId, credit.mergedAt);
    const entry = totals.get(credit.personId) ?? { issuesClosed: 0, issuesClosedWeighted: 0 };
    entry.issuesClosed += 1;
    entry.issuesClosedWeighted += credit.weight;
    totals.set(credit.personId, entry);
  }
  return totals;
}

interface RunRows {
  areas: AreaRow[];
  people: PersonStatsRow[];
  weekly: PersonWeeklyRow[];
  repo: RepoStatsRow;
  repoWeekly: RepoWeeklyRow[];
  clusters: FeatureClusterRow[];
  commits: CommitAggregates;
}

/** Everything that is not a commit: PR, review and issue metrics, then the rows of every table. */
async function buildRows(
  ctx: StageContext,
  input: {
    snapshot: HeadSnapshot;
    prInputs: PrInputs;
    personKinds: PersonKinds;
    aggregator: CommitAggregator;
    repoWeekly: RepoWeekly;
    sinks: { weekly: PersonWeekly; activity: ReturnType<typeof createActivityTracker> };
  },
): Promise<RunRows> {
  const { db } = ctx.deps;
  const repoId = requireRepo(ctx).id;
  const syncedAt = ctx.run.githubSyncedAt;
  const { snapshot, prInputs, personKinds, aggregator, repoWeekly, sinks } = input;
  const { prs, merged, factOf, areas: prAreas, creditsByPr } = prInputs;
  const isBot = (personId: PersonId) => personKinds.get(personId) === 'bot';
  const kindOf = (prNumber: number) => factOf.get(prNumber)?.kind ?? 'other';

  const prTotals = computePrActivity(
    prs.map((pr) => ({
      number: pr.number,
      authorPersonId: pr.authorPersonId,
      kind: kindOf(pr.number),
      createdAt: pr.createdAt.getTime(),
      mergedAt: isMerged(pr) ? (pr.mergedAt?.getTime() ?? null) : null,
      firstResponseAt: pr.firstResponseAt?.getTime() ?? null,
      firstResponderPersonId: pr.firstResponderPersonId,
    })),
    creditsByPr,
    sinks,
  );
  const reviews = computeReviewMetrics(await getReviewPairs(db, { repoId, syncedAt }), isBot);
  const links = await getClosingIssueLinks(db, { repoId, syncedAt });
  const issueCredits = computeIssueCredits(
    merged.map((pr) => ({
      number: pr.number,
      mergedAt: pr.mergedAt?.getTime() ?? 0,
      credits: creditsByPr.get(pr.number) ?? [],
      issueNumbers: links.get(pr.number) ?? [],
    })),
    await getIssues(db, repoId),
  );
  const issueTotals = recordReviewAndIssueEvents(sinks, reviews.events, issueCredits);
  addRepoWeeklyEvents(repoWeekly, {
    mergedPrs: merged.map((pr) => ({
      mergedAt: pr.mergedAt?.getTime() ?? 0,
      credits: creditsByPr.get(pr.number) ?? [],
    })),
    issueCredits,
    reviewEvents: reviews.events,
    isBot,
  });

  const commits = aggregator.finish();
  const people = buildPersonStatsRows({
    activity: sinks.activity,
    isBot,
    commits: commits.persons,
    prs: prTotals,
    reviews: reviews.totals,
    issues: issueTotals,
  });
  const { tree, moduleAreaOf } = snapshot;
  const areas = buildAreaRows({
    tree,
    modules: snapshot.modules,
    headFiles: snapshot.files,
    stats: commits.areas,
  });
  const root = areas[0];
  const repo = buildRepoStatsRow({
    commits: commits.repo,
    people,
    personKinds,
    mergedPrs: merged.map((pr) => ({
      kind: kindOf(pr.number),
      credits: creditsByPr.get(pr.number) ?? [],
    })),
    issueCredits,
    isBot,
    ownershipLinesTotal: root?.ownershipLines ?? 0,
    modulesCount: new Set(snapshot.files.map((f) => moduleAreaOf[tree.deepestAreaId(f.path)])).size,
    headFilesByClass: root?.filesByClass ?? emptyClassCounts(),
  });
  const modules = new Map(
    areas.filter((a) => a.isModule).map((a) => [a.id, { path: a.path, name: a.name }]),
  );
  const clusterPrs: CreditedClusterPr[] = merged.map((pr) => ({
    number: pr.number,
    kind: kindOf(pr.number),
    mergedAt: pr.mergedAt?.getTime() ?? 0,
    scope: pr.convScope,
    labels: pr.labels,
    moduleAreaId: prAreas.get(pr.number)?.primaryAreaId ?? 0,
    credits: creditsByPr.get(pr.number) ?? [],
  }));
  const weekly = sinks.weekly.rows();
  return {
    areas,
    people,
    weekly,
    repo,
    repoWeekly: repoWeekly.rows(contributorsByWeek(weekly, isBot)),
    clusters: buildAllFeatureClusters(clusterPrs, modules, isBot),
    commits,
  };
}

async function writeRows(
  ctx: StageContext,
  rows: RunRows,
  prInputs: PrInputs,
  isReverted: (prNumber: number) => boolean,
): Promise<void> {
  const { db } = ctx.deps;
  const runId = ctx.run.id;
  await writeRunAreas(db, runId, rows.areas);
  await writeRunPersonStats(db, runId, rows.people);
  await writeRunPersonWeekly(db, runId, rows.weekly);
  await writeRunRepoWeekly(db, runId, rows.repoWeekly);
  await writeRunAreaPersonStats(
    db,
    runId,
    rows.commits.areaPersons.map((stats) => ({
      areaId: stats.areaId,
      personId: stats.personId,
      survivingLines: 0,
      survivingShare: 0,
      linesAddedEffective: stats.linesAddedEffective,
      linesDeletedEffective: stats.linesDeletedEffective,
      commits: stats.commits,
      prsMerged: stats.prsMerged,
      firstAt: new Date(stats.firstAt),
      lastAt: new Date(stats.lastAt),
    })),
  );
  await writeRunPrs(
    db,
    runId,
    prInputs.prs.map((pr) => {
      const areas = prInputs.areas.get(pr.number);
      const fact = prInputs.factOf.get(pr.number);
      return {
        prNumber: pr.number,
        kind: fact?.kind ?? 'other',
        kindSource: fact?.kindSource ?? 'none',
        primaryAreaId: areas?.primaryAreaId ?? null,
        moduleAreaIds: areas?.moduleAreaIds ?? [],
        linesEffective: areas?.linesEffective ?? 0,
        isReverted: isReverted(pr.number),
      };
    }),
  );
  await writeRunPrCredits(
    db,
    runId,
    prInputs.facts.flatMap((fact) =>
      fact.credits.map((credit) => ({
        prNumber: fact.number,
        personId: credit.personId,
        role: credit.role,
      })),
    ),
  );
  await writeRunFeatureClusters(
    db,
    runId,
    rows.clusters.map((cluster) => ({
      ...cluster,
      firstMergedAt: new Date(cluster.firstMergedAt),
      lastMergedAt: new Date(cluster.lastMergedAt),
    })),
  );
  await writeRunRepoStats(db, runId, rows.repo);
}

/**
 * Stage 5: computes every non-blame metric and the structure of the run from base facts
 * (METRICS §3-§8) and writes the per-run tables (DATA_MODEL §7, ADR 0003): `run_files`,
 * `run_areas`, `run_prs`, `run_pr_credits`, `run_person_stats`, `run_person_weekly`, `run_repo_weekly`,
 * `run_area_person_stats`, `run_area_person_weekly`, `run_repo_stats` and `run_feature_clusters`.
 * Ownership columns (surviving lines, bus factor, ...) keep their defaults for `analyzing_ownership`.
 * Commits stream through the pure reducers in `@shiplog/core` page by page; only per-person,
 * per-area and per-week maps stay in memory. PRs, reviews and issues are bounded by the run's
 * `github_synced_at`, so a newer sync never leaks into this run (ARCHITECTURE §5).
 *
 * Always a full recompute: the run's rows are deleted first and written again, so a retry yields
 * identical tables.
 */
export function createAggregating(limits: AggregationLimits = DEFAULT_AGGREGATION_LIMITS): StageFn {
  return async (ctx) => {
    const { deps, run, signal, log } = ctx;
    const { db, config } = deps;
    const repo = requireRepo(ctx);

    await ctx.progress({ done: 0, total: null, label: 'Reading the tree at HEAD' });
    const snapshot = await readHeadSnapshot(deps, {
      repoId: repo.id,
      repoName: repo.name,
      repoDir: repoDirFor(config.dataDir, repo.id),
      headSha: requireHeadSha(ctx),
      signal,
      onProgress: (inspected) =>
        ctx.progress({ done: inspected, total: null, label: 'Inspecting files at HEAD' }),
    });
    const { tree, moduleAreaOf } = snapshot;

    await ctx.progress({ done: 0, total: null, label: 'Reading pull requests' });
    const personKinds = await getPersonKinds(db, repo.id);
    const prInputs = await readPrInputs(ctx, snapshot);
    const orders = await getCommitOrders(db, repo.id);
    const lineage = buildLineage(
      await getRenameEvents(db, repo.id),
      new Set(snapshot.files.map((file) => file.path)),
    );
    const sinks = { weekly: createPersonWeekly(), activity: createActivityTracker() };
    const repoWeekly = createRepoWeekly();
    const aggregator = createCommitAggregator({
      tree,
      weeklyAreaIds: weeklyAreaIds(tree, snapshot.modules),
      moduleAreaOf: (areaId) => moduleAreaOf[areaId] ?? 0,
      lineage,
      isBot: (personId) => personKinds.get(personId) === 'bot',
      revertedShas: computeRevertedShas(await getRevertEdges(db, repo.id)),
      repoWeekly,
      ...sinks,
    });

    await deleteRunAggregates(db, run.id);
    await writeRunFiles(
      db,
      run.id,
      snapshot.files.map((file) => {
        const areaId = tree.deepestAreaId(file.path);
        return {
          path: file.path,
          blobSha: file.blobSha,
          fileClass: file.fileClass,
          lineCount: file.lineCount,
          byteSize: file.byteSize,
          areaId,
          moduleAreaId: moduleAreaOf[areaId] ?? 0,
        };
      }),
    );
    // Merged PRs first: their weekly rows wait in the aggregator until their week is drained.
    for (const pr of prInputs.merged) {
      aggregator.recordPrMerged({
        areaIds: prInputs.areas.get(pr.number)?.areaIds ?? [],
        personIds: prInputs.creditsByPr.get(pr.number) ?? [],
        at: pr.mergedAt?.getTime() ?? 0,
      });
    }
    const weeklyWriter = createAreaWeeklyWriter(ctx, limits);
    await aggregateCommits(ctx, {
      aggregator,
      landing: landingCredits(prInputs.prs, prInputs.facts),
      orders,
      writeWeekly: weeklyWriter.write,
    });
    await weeklyWriter.flush();

    const rows = await buildRows(ctx, {
      snapshot,
      prInputs,
      personKinds,
      aggregator,
      repoWeekly,
      sinks,
    });
    await ctx.progress({ done: 0, total: null, label: 'Writing results' });
    await writeRows(ctx, rows, prInputs, (n) => rows.commits.revertedPrNumbers.has(n));

    log.info(
      { people: rows.people.length, areas: rows.areas.length, prs: prInputs.prs.length },
      'aggregated',
    );
    if (!weeklyWriter.isTruncated()) return { status: 'done' };
    const warning: RunWarning = {
      code: 'area_weekly_depth_limited',
      message: 'Weekly area history was cut at the safety limit.',
      data: { maxRows: limits.areaWeeklyRowCap },
    };
    return { status: 'degraded', warnings: [warning] };
  };
}

export const aggregating: StageFn = createAggregating();
