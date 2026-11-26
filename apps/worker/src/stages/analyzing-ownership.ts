import {
  AppError,
  type BlamedCommit,
  blameVersion,
  buildPrFacts,
  CLASSIFIER_VERSION,
  computeCredits,
  createOwnershipAccumulator,
  extrapolate,
  landingCredits,
  type OwnershipArea,
  type OwnershipPerson,
  type OwnershipResult,
  ownershipCoverage,
  type PersonId,
  parseIgnoreRevs,
  planBlame,
  type RunWarning,
  SWEEP_VERSION,
  sha256Hex,
  survivalRate,
} from '@shiplog/core';
import {
  getAreaPersonLastAt,
  getBlamedCommits,
  getBlamedShas,
  getCachedBlamePaths,
  getOwnershipAreas,
  getOwnershipFiles,
  getOwnershipPeople,
  getPrCreditEvidence,
  getPullRequests,
  getSweepShas,
  type OwnershipFileRow,
  type OwnershipPersonRow,
  streamBlameAreaLines,
} from '@shiplog/db/worker';
import { pruneBlameCache, type RunOwnership, writeRunOwnership } from '@shiplog/db/write';
import { BLAME_FLAGS, readBlobs } from '@shiplog/git';
import type { StageContext, StageFn } from '../pipeline/types';
import { type BlameBatchSummary, blameTargets } from './blame-files';
import { repoDirFor, requireHeadSha, requireRepo } from './support';

const IGNORE_REVS_FILE = '.git-blame-ignore-revs';

/**
 * The commits of HEAD's `.git-blame-ignore-revs`, as full shas of the repository's hash length.
 * Anything else (an abbreviated sha, or a SHA-256 name in a SHA-1 repository) would make
 * `git blame` fail on the whole file.
 */
async function readHeadIgnoreRevs(ctx: StageContext): Promise<Set<string>> {
  const { deps, signal } = ctx;
  const headSha = requireHeadSha(ctx);
  const repoDir = repoDirFor(deps.config.dataDir, requireRepo(ctx).id);
  const revs = new Set<string>();
  const name = `${headSha}:${IGNORE_REVS_FILE}`;
  for await (const blob of readBlobs(deps.git, repoDir, [name], { signal })) {
    for (const sha of parseIgnoreRevs(blob.content?.toString('utf8') ?? '')) {
      if (sha.length === headSha.length) revs.add(sha);
    }
  }
  return revs;
}

/** Commits that can own lines: scanned, not a sweep, with credited persons (METRICS §2.4, §3.4). */
async function creditedCommits(
  ctx: StageContext,
  shas: readonly string[],
  ignoredRevs: ReadonlySet<string>,
) {
  const { db } = ctx.deps;
  const repoId = requireRepo(ctx).id;
  const syncedAt = ctx.run.githubSyncedAt;
  const prs = await getPullRequests(db, { repoId, syncedAt });
  const facts = buildPrFacts(prs, await getPrCreditEvidence(db, { repoId, syncedAt }));
  const landing = landingCredits(prs, facts);
  const credited = new Map<string, BlamedCommit>();
  for (const commit of await getBlamedCommits(db, repoId, shas)) {
    // Lines left on an ignored commit had no earlier author to hand them to (METRICS §3.4).
    if (commit.isSweep || ignoredRevs.has(commit.sha)) continue;
    const credits = computeCredits(
      { sha: commit.sha, subject: commit.subject, authors: commit.authorPersonIds },
      landing,
    );
    if (credits.length > 0)
      credited.set(commit.sha, { authoredAt: commit.authoredAt.getTime(), credits });
  }
  return credited;
}

/** The directory tree with each area's own source and test lines and its module (METRICS §8.2). */
async function ownershipAreas(
  ctx: StageContext,
  files: readonly OwnershipFileRow[],
  blamed: ReadonlySet<string>,
): Promise<OwnershipArea[]> {
  const rows = await getOwnershipAreas(ctx.deps.db, ctx.run.id);
  const areas: OwnershipArea[] = [];
  for (const row of rows) {
    // Area ids are dense, so a parent is always already in the list.
    if (row.id !== areas.length) throw new AppError('INTERNAL', 'run areas are not numbered 0..n');
    const parent = row.parentId === null ? undefined : areas[row.parentId];
    areas.push({
      id: row.id,
      parentId: row.parentId,
      isModule: row.isModule,
      moduleId: row.isModule || !parent ? row.id : parent.moduleId,
      ownershipLines: 0,
      blamedLines: 0,
    });
  }
  for (const file of files) {
    const area = areas[file.areaId];
    if (!area) continue;
    area.ownershipLines += file.lineCount;
    if (blamed.has(file.path)) area.blamedLines += file.lineCount;
  }
  return areas;
}

/** Per-module scale factors: 1 when every file was blamed, else total over blamed lines (§11). */
function moduleScale(
  areas: readonly OwnershipArea[],
  isSampled: boolean,
): (moduleId: number) => number {
  if (!isSampled) return () => 1;
  const total = new Map<number, number>();
  const blamed = new Map<number, number>();
  for (const area of areas) {
    total.set(area.moduleId, (total.get(area.moduleId) ?? 0) + area.ownershipLines);
    blamed.set(area.moduleId, (blamed.get(area.moduleId) ?? 0) + area.blamedLines);
  }
  const factors = extrapolate(total, blamed);
  return (moduleId) => factors.get(moduleId) ?? 0;
}

const ownershipPerson = (row: OwnershipPersonRow): OwnershipPerson => ({
  isBot: row.isBot,
  lastContributionAt: row.lastContributionAt.getTime(),
});

/** Rows for `writeRunOwnership`: one per person (rates need people without survivors too). */
async function ownershipRows(
  ctx: StageContext,
  result: OwnershipResult,
  people: readonly OwnershipPersonRow[],
  hasBlameData: boolean,
): Promise<Omit<RunOwnership, 'method' | 'coverage'>> {
  const byPerson = new Map(result.persons.map((p) => [p.personId, p]));
  const personRows = people.map((person) => {
    const own = byPerson.get(person.personId);
    const surviving = own?.survivingLines ?? 0;
    return {
      personId: person.personId,
      survivingLines: surviving,
      survivingShare: own?.survivingShare ?? 0,
      // Without any blame result there is no evidence about survival, so it stays unknown.
      survivalRate: hasBlameData ? survivalRate(surviving, person.linesAddedOwnership) : null,
      modulesTopOwner: own?.modulesTopOwner ?? 0,
      modulesSoleKnowledge: own?.modulesSoleKnowledge ?? 0,
    };
  });
  const owners = result.areas.flatMap((a) =>
    a.topOwnerPersonId === null ? [] : [{ areaId: a.areaId, personId: a.topOwnerPersonId }],
  );
  const lastAt = await getAreaPersonLastAt(ctx.deps.db, ctx.run.id, owners);
  return {
    survivingLinesAttributed: result.survivingLinesAttributed,
    modulesAtRisk: result.modulesAtRisk,
    persons: personRows,
    weekly: result.weekly,
    // Pairs that `aggregating` did not write (lines moved in from other areas) get the range of
    // the commits behind their lines.
    areaPersons: result.areaPersons.map(({ firstAuthoredAt, lastAuthoredAt, ...pair }) => ({
      ...pair,
      firstAt: new Date(firstAuthoredAt),
      lastAt: new Date(lastAuthoredAt),
    })),
    areas: result.areas.map(({ topOwnerLastAuthoredAt, ...area }) => ({
      ...area,
      topOwnerLastActiveAt:
        area.topOwnerPersonId === null
          ? null
          : (lastAt.get(`${area.areaId}:${area.topOwnerPersonId}`) ??
            (topOwnerLastAuthoredAt === null ? null : new Date(topOwnerLastAuthoredAt))),
    })),
  };
}

function warningsFor(input: {
  isPlanSampled: boolean;
  coverage: number;
  summary: BlameBatchSummary;
  timedOut: number;
  files: number;
  blamedFiles: number;
}): RunWarning[] {
  const data = { coverage: input.coverage, files: input.files, blamedFiles: input.blamedFiles };
  const warnings: RunWarning[] = [];
  if (input.isPlanSampled) {
    warnings.push({
      code: 'ownership_sampled',
      message: 'Code ownership is estimated from a sample of files.',
      data,
    });
  }
  if (input.summary.notStarted > 0) {
    warnings.push({
      code: 'ownership_budget_exceeded',
      message:
        'Ownership analysis ran out of time, so ownership is estimated from the files analyzed so far.',
      data: { ...data, notAnalyzed: input.summary.notStarted },
    });
  }
  if (input.timedOut > 0) {
    warnings.push({
      code: 'blame_files_timed_out',
      message: 'Some files took too long to analyze and were left out of ownership figures.',
      data: { files: input.timedOut },
    });
  }
  return warnings;
}

/**
 * Stage 6: surviving lines, footprint, bus factor and knowledge risk from `git blame` at HEAD
 * (METRICS §3.4, §7.1, §7.2). Source and test files are blamed per blob and the result is cached
 * (`blame_files`), so an unchanged blob is never blamed twice; a changed ignore-revs set, flag set
 * or sweep version changes `blame_version` and starts over. Over `BLAME_MAX_FILES` / `_LINES`, a
 * deterministic sample is blamed and figures are extrapolated per module (ARCHITECTURE §11). The
 * ownership columns of the `run_*` tables are then rewritten in one transaction.
 */
export const analyzingOwnership: StageFn = async (ctx) => {
  const { deps, run, signal, log } = ctx;
  const { db, config, clock } = deps;
  const repo = requireRepo(ctx);
  const startedAt = clock.now().getTime();

  const files = await getOwnershipFiles(db, run.id);
  const headIgnoreRevs = await readHeadIgnoreRevs(ctx);
  // Sweeps are skipped by blame like the project's own ignore list, but only the latter keys the cache.
  const ignoreRevs = new Set([...(await getSweepShas(db, repo.id)), ...headIgnoreRevs]);
  const version = blameVersion({
    flags: BLAME_FLAGS,
    sweepVersion: SWEEP_VERSION,
    classifierVersion: CLASSIFIER_VERSION,
    gitattributesHash: repo.gitattributesHash ?? '',
    headIgnoreRevs,
  });
  const scope = {
    repoId: repo.id,
    runId: run.id,
    blameVersion: version,
    timeoutBudgetMs: config.blameFileTimeoutMs,
  };
  // Seeded by the repository and the cache key, not the run, so a later run chooses the same
  // sample and finds it cached.
  const seed = `${repo.id}:${version}`;
  const plan = planBlame(
    files.map((f) => ({ path: f.path, lines: f.lineCount, moduleId: f.moduleAreaId })),
    { maxFiles: config.blameMaxFiles, maxLines: config.blameMaxLines },
    seed,
  );

  const cached = await getCachedBlamePaths(db, scope);
  const summary = await blameHead(ctx, {
    plan,
    files,
    cached,
    version,
    ignoreRevs,
    seed,
    stopAt: startedAt + config.blameStageBudgetMs,
  });

  await ctx.progress({ done: 0, total: null, label: 'Attributing surviving lines' });
  const statuses = await getCachedBlamePaths(db, scope);
  const blamedPaths = new Set([...statuses].filter(([, s]) => s === 'ok').map(([p]) => p));
  const timedOut = [...statuses.values()].filter((s) => s === 'timeout').length;
  const isExtrapolated = plan.method === 'sampled' || summary.notStarted > 0;
  const areas = await ownershipAreas(ctx, files, blamedPaths);
  const credited = await creditedCommits(ctx, await getBlamedShas(db, scope), ignoreRevs);
  const people = await getOwnershipPeople(db, run.id);
  const accumulator = createOwnershipAccumulator({
    areas,
    scaleOfModule: moduleScale(areas, isExtrapolated),
    extrapolated: isExtrapolated,
    commits: credited,
    people: new Map<PersonId, OwnershipPerson>(
      people.map((person) => [person.personId, ownershipPerson(person)]),
    ),
    // Pinned to the run, so a re-execution judges activity at the same moment.
    asOf: run.githubSyncedAt ?? run.startedAt ?? clock.now(),
  });
  for await (const page of streamBlameAreaLines(db, scope)) {
    signal.throwIfAborted();
    for (const row of page) accumulator.add(row.areaId, row.commitSha, row.lines);
  }

  const blamedLines = areas.reduce((sum, a) => sum + a.blamedLines, 0);
  const totalLines = areas.reduce((sum, a) => sum + a.ownershipLines, 0);
  const coverage = ownershipCoverage(blamedLines, totalLines);
  const rows = await ownershipRows(
    ctx,
    accumulator.finish(),
    people,
    blamedPaths.size > 0 || files.length === 0,
  );
  await ctx.progress({ done: 0, total: null, label: 'Writing results' });
  const method = isExtrapolated ? 'sampled' : 'full';
  await writeRunOwnership(db, run.id, { method, coverage, ...rows });
  await pruneBlameCache(db, scope);

  log.info(
    {
      files: files.length,
      blamedFiles: blamedPaths.size,
      method,
      coverage,
      newlyBlamed: summary.blamed,
      timedOut,
      errored: summary.errored,
      skippedPaths: summary.skipped,
      notStarted: summary.notStarted,
    },
    'ownership analyzed',
  );
  const warnings = warningsFor({
    isPlanSampled: plan.method === 'sampled',
    coverage,
    summary,
    timedOut,
    files: files.length,
    blamedFiles: blamedPaths.size,
  });
  return warnings.length > 0 ? { status: 'degraded', warnings } : { status: 'done' };
};

/** Blames the planned files that are not cached yet, most useful first when time may run out. */
async function blameHead(
  ctx: StageContext,
  input: {
    plan: ReturnType<typeof planBlame>;
    files: readonly OwnershipFileRow[];
    cached: ReadonlyMap<string, string>;
    version: string;
    ignoreRevs: ReadonlySet<string>;
    seed: string;
    stopAt: number;
  },
): Promise<BlameBatchSummary> {
  const { deps } = ctx;
  const { config } = deps;
  const repo = requireRepo(ctx);
  const byPath = new Map(input.files.map((f) => [f.path, f]));
  let todo = input.plan.files.filter((f) => !input.cached.has(f.path));
  if (input.plan.method === 'full') {
    // The budget may run out half way: a hash order spreads what is blamed over all modules,
    // where path order would leave whole directories unseen.
    const key = (path: string) => sha256Hex(`${input.seed}\0${path}`);
    todo = todo
      .map((f) => ({ f, k: key(f.path) }))
      .sort((a, b) => (a.k < b.k ? -1 : 1))
      .map((x) => x.f);
  }
  return blameTargets(
    {
      db: deps.db,
      git: deps.git,
      repoId: repo.id,
      repoDir: repoDirFor(config.dataDir, repo.id),
      headSha: requireHeadSha(ctx),
      blameVersion: input.version,
      ignoreRevs: input.ignoreRevs,
      concurrency: config.blameConcurrency,
      fileTimeoutMs: config.blameFileTimeoutMs,
      stopAt: input.stopAt,
      now: () => deps.clock.now().getTime(),
      knownOk: [...input.cached.values()].filter((status) => status === 'ok').length,
      log: ctx.log,
      signal: ctx.signal,
      onProgress: (done, total) =>
        ctx.progress({ done, total, label: `Blaming files (${done} of ${total})` }),
    },
    todo.map((f) => ({ path: f.path, blobSha: (byPath.get(f.path) as OwnershipFileRow).blobSha })),
  );
}
