import {
  AppError,
  CLUSTER_NAME_PROMPT_VERSION,
  classifyPath,
  isAppError,
  mapConcurrent,
  PERSON_NARRATIVE_PROMPT_VERSION,
  PR_SUMMARY_PROMPT_VERSION,
  type PrKind,
  parseGitattributes,
  type RunWarning,
  toAppError,
  warningCopy,
} from '@shiplog/core';
import { mapDbError } from '@shiplog/db';
import {
  getCurrentSummaries,
  getLlmCacheEntry,
  getMergedPrsNewestFirst,
  getNarrativePeople,
  getPersonNarrativeInput,
  getPrSummaryCache,
  getPrSummaryInputs,
  getRunClusters,
  type PrSummaryInputRow,
  type RunClusterRow,
} from '@shiplog/db/worker';
import {
  addRunWarnings,
  applyLlmPrKinds,
  setClusterNames,
  updateRunFields,
  writeLlmCacheEntry,
  writePersonNarrative,
  writePrSummary,
} from '@shiplog/db/write';
import {
  clusterNamePrompt,
  hashInput,
  type LlmProvider,
  type LlmTier,
  llmCacheKey,
  NARRATIVE_MAX_PRS,
  type PersonNarrativeData,
  type PersonNarrativeDraft,
  type Prompt,
  type PrSummaryData,
  personNarrativePrompt,
  prSummaryPrompt,
  validateCitations,
} from '@shiplog/llm';
import type { StageContext, StageFn, StageOutcome } from '../pipeline/types';
import { requireRepo } from './support';

/** Pull requests read and summarized per round trip. */
const PR_BATCH = 200;
/**
 * After this many failed calls in a row (provider unavailable, or requests it rejects) the provider
 * is treated as unusable for the run, so a systemic problem costs five calls, not thousands.
 */
const MAX_CONSECUTIVE_FAILURES = 5;
/** Largest number of clusters named per run; the biggest clusters come first. */
const MAX_CLUSTER_NAMES = 500;
const CLUSTER_ONE_LINERS = 12;
/** Paths are classified without repository attributes: the label is only context for the model. */
const NO_ATTRIBUTES = { attributes: parseGitattributes(''), generatedPaths: new Set<string>() };

/** What happened to the provider during the stage, for the stage's warnings and log line. */
interface Tally {
  /** Calls answered by the provider. */
  generated: number;
  /** Items served from cache without a call. */
  cached: number;
  /** Replies that failed the schema twice; stored as `invalid`. */
  invalid: number;
  refused: number;
  unavailable: number;
  /** Requests the provider rejected (400, 422, token limit); never stored. */
  badRequests: number;
  /** Set after `LLM_AUTH`, an outage, repeated rejections or the rate-limit budget: no further call. */
  isStopped: boolean;
  isAuthFailed: boolean;
  isRateLimited: boolean;
  /** Tiers whose model the provider does not have; calls for them are skipped. */
  missingTiers: Set<LlmTier>;
  consecutiveFailures: number;
}

/** A cache hit costs no call; a stored refusal or invalid output still counts as not summarized. */
function countCached(tally: Tally, status: 'ok' | 'invalid' | 'refused' | 'error'): void {
  if (status === 'invalid') tally.invalid += 1;
  else if (status === 'refused') tally.refused += 1;
  else tally.cached += 1;
}

type Outcome<T> =
  | { status: 'ok'; value: T; provider: string; model: string; servedModel: string; usage: Usage }
  | {
      status: 'invalid' | 'refused';
      provider: string;
      model: string;
      servedModel: null;
    }
  | { status: 'skipped' };

interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** When the stage's rate-limit waiting must end: the budget counted from its first start. */
function rateLimitDeadline(ctx: StageContext): number {
  const startedAt = Date.parse(ctx.run.stages.summarizing?.startedAt ?? '');
  const start = Number.isNaN(startedAt) ? ctx.deps.clock.now().getTime() : startedAt;
  return start + ctx.deps.config.llm.rateLimitBudgetMs;
}

const isUsable = (tally: Tally, tier: LlmTier): boolean =>
  !tally.isStopped && !tally.missingTiers.has(tier);

/**
 * One provider call with the stage's error policy. A refusal or invalid output is a result for
 * that item and is stored; a rejected request (`LLM_BAD_REQUEST`) is not stored, so a later run
 * tries again. A bad credential, an outage, repeated rejections or a spent rate-limit budget stop
 * all further calls; a missing model stops its tier. A rate limit that fits the budget propagates
 * so the stage wrapper delays the job until `retryAt`; so does anything unexpected.
 */
async function generate<D, O>(
  ctx: StageContext,
  tally: Tally,
  prompt: Prompt<D, O>,
  input: string,
): Promise<Outcome<O>> {
  const llm = ctx.deps.llm as LlmProvider;
  if (!isUsable(tally, prompt.tier)) return { status: 'skipped' };
  // A job that already waited out rate limits past the budget makes no more calls.
  if (
    (ctx.run.stages.summarizing?.attempts ?? 1) > 1 &&
    ctx.deps.clock.now().getTime() > rateLimitDeadline(ctx)
  ) {
    tally.isRateLimited = true;
    tally.isStopped = true;
    return { status: 'skipped' };
  }
  try {
    const result = await llm.generateObject({
      tier: prompt.tier,
      system: prompt.system,
      input,
      schema: prompt.schema,
      schemaName: prompt.schemaName,
      maxOutputTokens: prompt.maxOutputTokens,
      effort: prompt.effort,
      signal: ctx.signal,
    });
    tally.generated += 1;
    tally.consecutiveFailures = 0;
    return { status: 'ok', ...result };
  } catch (error) {
    if (!isAppError(error)) throw error;
    const failed = { provider: llm.name, model: llm.modelFor(prompt.tier), servedModel: null };
    switch (error.code) {
      case 'LLM_AUTH':
        tally.isAuthFailed = true;
        tally.isStopped = true;
        return { status: 'skipped' };
      case 'LLM_MODEL_UNAVAILABLE':
        tally.missingTiers.add(prompt.tier);
        return { status: 'skipped' };
      case 'LLM_REFUSED':
        tally.refused += 1;
        return { status: 'refused', ...failed };
      case 'LLM_INVALID_OUTPUT':
        tally.invalid += 1;
        return { status: 'invalid', ...failed };
      case 'LLM_BAD_REQUEST':
      case 'LLM_UNAVAILABLE':
        if (error.code === 'LLM_BAD_REQUEST') tally.badRequests += 1;
        else tally.unavailable += 1;
        tally.consecutiveFailures += 1;
        if (tally.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) tally.isStopped = true;
        return { status: 'skipped' };
      case 'LLM_RATE_LIMITED': {
        const until = (error.retryAt ?? ctx.deps.clock.now()).getTime();
        if (until <= rateLimitDeadline(ctx)) throw error;
        tally.isRateLimited = true;
        tally.isStopped = true;
        return { status: 'skipped' };
      }
      default:
        throw error;
    }
  }
}

function prSummaryData(row: PrSummaryInputRow): PrSummaryData {
  return {
    number: row.number,
    title: row.title,
    body: row.body,
    labels: row.labels,
    files: row.files.map((file) => ({
      ...file,
      fileClass: classifyPath(file.path, NO_ATTRIBUTES),
    })),
    commitSubjects: row.commitHeadlines,
    issueTitles: row.issueTitles,
    additions: row.additions,
    deletions: row.deletions,
    changedFiles: row.changedFiles,
  };
}

/**
 * Summaries of the newest merged PRs, up to the cap. Cached by (PR, prompt version, model) plus
 * `input_hash`: only a PR that is new or whose input changed reaches the provider.
 */
async function summarizePrs(
  ctx: StageContext,
  tally: Tally,
  merged: readonly { number: number }[],
): Promise<void> {
  const { db, llm, config } = ctx.deps;
  const provider = llm as LlmProvider;
  const repoId = requireRepo(ctx).id;
  const model = provider.modelFor(prSummaryPrompt.tier);
  const promptVersion = prSummaryPrompt.promptVersion;
  let done = 0;
  await ctx.progress({ done, total: merged.length, label: 'Summarizing pull requests' });
  for (let start = 0; start < merged.length; start += PR_BATCH) {
    ctx.signal.throwIfAborted();
    const numbers = merged.slice(start, start + PR_BATCH).map((pr) => pr.number);
    const [rows, cache] = await Promise.all([
      getPrSummaryInputs(db, { repoId, numbers }),
      getPrSummaryCache(db, { repoId, promptVersion, model, numbers }),
    ]);
    const todo = rows.flatMap((row) => {
      const input = prSummaryPrompt.buildInput(prSummaryData(row));
      const inputHash = hashInput(promptVersion, input);
      const hit = cache.get(row.number);
      if (hit?.inputHash === inputHash) {
        countCached(tally, hit.status);
        return [];
      }
      return [{ number: row.number, input, inputHash }];
    });
    await mapConcurrent(
      todo,
      config.llm.concurrency,
      async (item) => {
        const outcome = await generate(ctx, tally, prSummaryPrompt, item.input);
        if (outcome.status === 'skipped') return;
        await writePrSummary(db, {
          repoId,
          prNumber: item.number,
          promptVersion,
          provider: outcome.provider,
          model: outcome.model,
          servedModel: outcome.servedModel,
          inputHash: item.inputHash,
          status: outcome.status,
          output: outcome.status === 'ok' ? outcome.value : null,
          inputTokens: outcome.status === 'ok' ? outcome.usage.inputTokens : 0,
          outputTokens: outcome.status === 'ok' ? outcome.usage.outputTokens : 0,
          now: ctx.deps.clock.now(),
        });
      },
      { signal: ctx.signal },
    );
    done += numbers.length;
    await ctx.progress({ done, total: merged.length, label: 'Summarizing pull requests' });
    if (!isUsable(tally, prSummaryPrompt.tier)) return;
  }
}

/** Summaries of many PRs, read in chunks to stay under the bind-parameter limit. */
async function readSummaries(
  ctx: StageContext,
  numbers: readonly number[],
): Promise<Map<number, { oneLine: string; kind: string; areas: string[] }>> {
  const repoId = requireRepo(ctx).id;
  const out = new Map<number, { oneLine: string; kind: string; areas: string[] }>();
  for (let i = 0; i < numbers.length; i += 5000) {
    const chunk = await getCurrentSummaries(ctx.deps.db, {
      repoId,
      promptVersion: PR_SUMMARY_PROMPT_VERSION,
      numbers: numbers.slice(i, i + 5000),
    });
    for (const [number, summary] of chunk) out.set(number, summary);
  }
  return out;
}

/** Deterministic fallback kinds yield to the summary's kind for PRs left at `kind_source = 'none'`. */
async function applyKinds(
  ctx: StageContext,
  merged: readonly { number: number; mergedAt: Date }[],
): Promise<void> {
  const summaries = await readSummaries(
    ctx,
    merged.map((pr) => pr.number),
  );
  const changes = merged.flatMap((pr) => {
    const kind = summaries.get(pr.number)?.kind;
    return kind && kind !== 'other'
      ? [{ prNumber: pr.number, kind: kind as PrKind, mergedAt: pr.mergedAt }]
      : [];
  });
  const changed = await applyLlmPrKinds(ctx.deps.db, ctx.run.id, changes);
  ctx.log.info({ candidates: changes.length, changed }, 'pr kinds applied');
}

interface ClusterJob {
  cacheKey: string;
  input: string;
  inputHash: string;
  subject: string;
  clusterIds: number[];
}

/** Clusters to name, one job per distinct input (a person's and the repository's may coincide). */
async function clusterJobs(
  ctx: StageContext,
  clusters: readonly RunClusterRow[],
  model: string,
): Promise<ClusterJob[]> {
  const named = clusters
    .filter((cluster) => !cluster.isOtherWork)
    .sort((a, b) => b.prNumbers.length - a.prNumbers.length || a.id - b.id)
    .slice(0, MAX_CLUSTER_NAMES);
  const summaries = await readSummaries(ctx, [...new Set(named.flatMap((c) => c.prNumbers))]);
  const jobs = new Map<string, ClusterJob>();
  for (const cluster of named) {
    // Newest first: higher PR numbers are newer.
    const oneLiners = [...cluster.prNumbers]
      .sort((a, b) => b - a)
      .flatMap((n) => summaries.get(n)?.oneLine ?? [])
      .slice(0, CLUSTER_ONE_LINERS);
    if (oneLiners.length === 0) continue;
    const input = clusterNamePrompt.buildInput({
      module: cluster.moduleName,
      scope: cluster.scope,
      oneLiners,
    });
    const inputHash = hashInput(clusterNamePrompt.promptVersion, input);
    const cacheKey = llmCacheKey('cluster_name', CLUSTER_NAME_PROMPT_VERSION, model, inputHash);
    const job = jobs.get(cacheKey) ?? {
      cacheKey,
      input,
      inputHash,
      subject: `cluster:${cluster.key}`,
      clusterIds: [],
    };
    job.clusterIds.push(cluster.id);
    jobs.set(cacheKey, job);
  }
  return [...jobs.values()];
}

/** Names feature clusters from their PR one-liners; grouping stays deterministic (METRICS §8.5). */
async function nameClusters(ctx: StageContext, tally: Tally): Promise<void> {
  const { db, llm, config, clock } = ctx.deps;
  const provider = llm as LlmProvider;
  const repoId = requireRepo(ctx).id;
  const model = provider.modelFor(clusterNamePrompt.tier);
  const jobs = await clusterJobs(ctx, await getRunClusters(db, ctx.run.id), model);
  const names: { id: number; name: string }[] = [];
  await ctx.progress({ done: 0, total: jobs.length, label: 'Naming feature clusters' });
  await mapConcurrent(
    jobs,
    config.llm.concurrency,
    async (job) => {
      const cached = await getLlmCacheEntry(db, job.cacheKey);
      let name: string | null = null;
      if (cached) {
        countCached(tally, cached.status);
        const parsed = clusterNamePrompt.schema.safeParse(cached.output);
        if (cached.status === 'ok' && parsed.success) name = parsed.data.name;
      } else {
        const outcome = await generate(ctx, tally, clusterNamePrompt, job.input);
        if (outcome.status === 'skipped') return;
        await writeLlmCacheEntry(db, {
          cacheKey: job.cacheKey,
          purpose: 'cluster_name',
          repoId,
          subject: job.subject,
          promptVersion: CLUSTER_NAME_PROMPT_VERSION,
          provider: outcome.provider,
          model: outcome.model,
          servedModel: outcome.servedModel,
          inputHash: job.inputHash,
          status: outcome.status,
          output: outcome.status === 'ok' ? outcome.value : null,
          inputTokens: outcome.status === 'ok' ? outcome.usage.inputTokens : 0,
          outputTokens: outcome.status === 'ok' ? outcome.usage.outputTokens : 0,
          now: clock.now(),
        });
        if (outcome.status === 'ok') name = outcome.value.name;
      }
      if (name) for (const id of job.clusterIds) names.push({ id, name: name.trim() });
    },
    { signal: ctx.signal },
  );
  await setClusterNames(db, ctx.run.id, names);
}

const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Everything a person's narrative is built from, or null when there is nothing to write about. */
async function narrativeData(
  ctx: StageContext,
  personId: number,
): Promise<{ data: PersonNarrativeData; creditedPrs: Set<number> } | null> {
  const repoId = requireRepo(ctx).id;
  const input = await getPersonNarrativeInput(ctx.deps.db, {
    runId: ctx.run.id,
    repoId,
    personId,
    promptVersion: PR_SUMMARY_PROMPT_VERSION,
    limit: NARRATIVE_MAX_PRS,
  });
  if (!input) return null;
  const summaries = await readSummaries(
    ctx,
    input.summarized.map((pr) => pr.number),
  );
  const prs = input.summarized.flatMap((pr) => {
    const summary = summaries.get(pr.number);
    return summary
      ? [
          {
            number: pr.number,
            mergedOn: isoDate(pr.mergedMs),
            oneLine: summary.oneLine,
            kind: pr.kind,
            areas: summary.areas,
          },
        ]
      : [];
  });
  const { stats } = input;
  return {
    creditedPrs: new Set(input.creditedPrs),
    data: {
      stats: {
        prsMerged: stats.prsMerged,
        firstContributionOn: isoDate(stats.firstContributionMs),
        lastContributionOn: isoDate(stats.lastContributionMs),
        activeWeeks: stats.activeWeeks,
        prsByKind: Object.fromEntries(Object.entries(stats.prsByKind).filter(([, n]) => n > 0)),
      },
      prs,
    },
  };
}

/**
 * One person's narrative: from the cache or the provider, then the citation rule, then written
 * when at least one claim survives. The raw draft is cached and re-validated on every run, so a
 * stricter rule applies to cached drafts too.
 */
async function writeNarrative(ctx: StageContext, tally: Tally, personId: number): Promise<void> {
  const { db, llm, clock } = ctx.deps;
  const provider = llm as LlmProvider;
  const repoId = requireRepo(ctx).id;
  const built = await narrativeData(ctx, personId);
  if (!built || built.data.prs.length === 0) return;

  const model = provider.modelFor(personNarrativePrompt.tier);
  const input = personNarrativePrompt.buildInput(built.data);
  const inputHash = hashInput(PERSON_NARRATIVE_PROMPT_VERSION, input);
  const cacheKey = llmCacheKey(
    'person_narrative',
    PERSON_NARRATIVE_PROMPT_VERSION,
    model,
    inputHash,
  );
  let draft: PersonNarrativeDraft | null = null;
  let used: { provider: string; model: string; servedModel: string | null } = {
    provider: provider.name,
    model,
    servedModel: null,
  };
  const cached = await getLlmCacheEntry(db, cacheKey);
  if (cached) {
    countCached(tally, cached.status);
    const parsed = personNarrativePrompt.schema.safeParse(cached.output);
    if (cached.status === 'ok' && parsed.success) {
      draft = parsed.data;
      used = { provider: cached.provider, model: cached.model, servedModel: cached.servedModel };
    }
  } else {
    const outcome = await generate(ctx, tally, personNarrativePrompt, input);
    if (outcome.status === 'skipped') return;
    await writeLlmCacheEntry(db, {
      cacheKey,
      purpose: 'person_narrative',
      repoId,
      subject: `person:${personId}`,
      promptVersion: PERSON_NARRATIVE_PROMPT_VERSION,
      provider: outcome.provider,
      model: outcome.model,
      servedModel: outcome.servedModel,
      inputHash,
      status: outcome.status,
      output: outcome.status === 'ok' ? outcome.value : null,
      inputTokens: outcome.status === 'ok' ? outcome.usage.inputTokens : 0,
      outputTokens: outcome.status === 'ok' ? outcome.usage.outputTokens : 0,
      now: clock.now(),
    });
    if (outcome.status === 'ok') {
      draft = outcome.value;
      used = { ...used, servedModel: outcome.servedModel };
    }
  }
  if (!draft) return;

  const checked = validateCitations(draft, built.creditedPrs);
  ctx.log.info(
    { personId, claimsTotal: checked.claimsTotal, claimsDropped: checked.claimsDropped },
    'narrative validated',
  );
  if (!checked.narrative) return;
  await writePersonNarrative(db, ctx.run.id, {
    personId,
    llmCacheKey: cacheKey,
    promptVersion: PERSON_NARRATIVE_PROMPT_VERSION,
    provider: used.provider,
    model: used.model,
    servedModel: used.servedModel,
    narrative: checked.narrative,
    claimsTotal: checked.claimsTotal,
    claimsDropped: checked.claimsDropped,
    now: clock.now(),
  });
}

/**
 * Narratives for people with at least `LLM_NARRATIVE_MIN_PRS` summarized merged PRs (METRICS §8.6),
 * at most `LLM_MAX_NARRATIVES_PER_RUN` of them, those with the most merged PRs first. Returns the
 * cap warning when people were left out.
 */
async function writeNarratives(ctx: StageContext, tally: Tally): Promise<RunWarning | null> {
  const { db, config } = ctx.deps;
  const eligible = await getNarrativePeople(db, {
    runId: ctx.run.id,
    repoId: requireRepo(ctx).id,
    promptVersion: PR_SUMMARY_PROMPT_VERSION,
    minPrs: config.llm.narrativeMinPrs,
  });
  const people = eligible.slice(0, config.llm.maxNarrativesPerRun);
  let done = 0;
  const label = 'Writing narratives';
  await ctx.progress({ done, total: people.length, label });
  await mapConcurrent(
    people,
    config.llm.concurrency,
    async ({ personId }) => {
      await writeNarrative(ctx, tally, personId);
      done += 1;
      await ctx.progress({ done, total: people.length, label });
    },
    { signal: ctx.signal },
  );
  return people.length < eligible.length
    ? warn('narratives_capped', { eligible: eligible.length, written: people.length })
    : null;
}

const warn = (code: RunWarning['code'], data?: Record<string, unknown>): RunWarning => ({
  code,
  message: warningCopy(code),
  ...(data ? { data } : {}),
});

/**
 * Stage 7: generated summaries (ARCHITECTURE §8, METRICS §8.5-8.6). Skipped, with the informational
 * `summaries_disabled` warning, when no provider is configured. Otherwise: one-line summaries of
 * the newest merged PRs (capped by `LLM_MAX_PR_SUMMARIES_PER_RUN`), the LLM kind fallback for PRs
 * with no deterministic kind, names for feature clusters, and narratives with validated citations.
 * Everything is cached by input, so a re-run only calls the provider for new or changed input.
 *
 * Failure policy: a bad credential ends all provider use for the run (`llm_auth_failed`); a rate
 * limit delays the job (the wrapper reads `retryAt`; finished items are already stored); refused,
 * invalid or unavailable items are skipped and reported as `summaries_partial`. Prompts and PR
 * text are never logged: only counts are.
 */
async function summarize(ctx: StageContext): Promise<StageOutcome> {
  const { deps, run, log } = ctx;
  const { db, llm, config } = deps;
  if (!llm) {
    await addRunWarnings(db, { runId: run.id, warnings: [warn('summaries_disabled')] });
    return { status: 'skipped', reason: 'no summary provider is configured' };
  }
  const repo = requireRepo(ctx);
  await updateRunFields(db, run.id, {
    llmProvider: llm.name,
    llmFastModel: llm.modelFor('fast'),
    llmSmartModel: llm.modelFor('smart'),
  });

  const tally: Tally = {
    generated: 0,
    cached: 0,
    invalid: 0,
    refused: 0,
    unavailable: 0,
    badRequests: 0,
    isStopped: false,
    isAuthFailed: false,
    isRateLimited: false,
    missingTiers: new Set(),
    consecutiveFailures: 0,
  };
  const warnings: RunWarning[] = [];
  const merged = await getMergedPrsNewestFirst(db, { runId: run.id, repoId: repo.id });
  const selected = merged.slice(0, config.llm.maxPrSummariesPerRun);
  if (selected.length < merged.length) {
    warnings.push(warn('summaries_capped', { total: merged.length, summarized: selected.length }));
  }

  await summarizePrs(ctx, tally, selected);
  // After a stop (bad credential, outage) these still use what is stored; only new calls are skipped.
  await applyKinds(ctx, selected);
  await nameClusters(ctx, tally);
  const narrativesCapped = await writeNarratives(ctx, tally);
  if (narrativesCapped) warnings.push(narrativesCapped);

  if (tally.isAuthFailed) {
    // Nothing the provider produced this run is claimed when it never accepted a request.
    if (tally.generated === 0) {
      await updateRunFields(db, run.id, {
        llmProvider: null,
        llmFastModel: null,
        llmSmartModel: null,
      });
    }
    warnings.push(warn('llm_auth_failed'));
  }
  if (tally.missingTiers.size > 0) {
    warnings.push(warn('llm_model_unavailable', { tiers: [...tally.missingTiers].sort() }));
  }
  if (tally.isRateLimited) warnings.push(warn('summaries_rate_limited'));
  const skipped = tally.invalid + tally.refused + tally.unavailable + tally.badRequests;
  if (!tally.isAuthFailed && (skipped > 0 || (tally.isStopped && !tally.isRateLimited))) {
    warnings.push(
      warn('summaries_partial', {
        invalid: tally.invalid,
        refused: tally.refused,
        unavailable: tally.unavailable,
        rejected: tally.badRequests,
      }),
    );
  }
  log.info(
    {
      provider: llm.name,
      prs: selected.length,
      generated: tally.generated,
      cached: tally.cached,
      invalid: tally.invalid,
      refused: tally.refused,
      unavailable: tally.unavailable,
      rejected: tally.badRequests,
    },
    'summaries written',
  );
  return warnings.length > 0 ? { status: 'degraded', warnings } : { status: 'done' };
}

/**
 * Stage 7: generated summaries (ARCHITECTURE §8, METRICS §8.5-8.6). Skipped, with the informational
 * `summaries_disabled` warning, when no provider is configured. Otherwise: one-line summaries of
 * the newest merged PRs (capped by `LLM_MAX_PR_SUMMARIES_PER_RUN`), the LLM kind fallback for PRs
 * with no deterministic kind, names for feature clusters, and narratives with validated citations.
 * Everything is cached by input, so a re-run only calls the provider for new or changed input.
 *
 * The stage is optional (ARCHITECTURE §4): it never fails the run. Shutdown and a rate limit that
 * fits the wait budget propagate (the job is resumed or delayed); a retryable error is left to the
 * queue until the last attempt; anything else ends the stage `degraded` with `summaries_partial`,
 * so the metrics are still published. Prompts and PR text are never logged: only counts are.
 */
export const summarizing: StageFn = async (ctx) => {
  try {
    return await summarize(ctx);
  } catch (error) {
    const err = toAppError(mapDbError(error));
    if (ctx.signal.aborted || err.code === 'ABORTED') throw error;
    // Provider and database errors can carry request text (a driver quotes the failed query, an
    // SDK quotes the server's answer), so only the code and a fixed message leave this stage.
    const safe = scrub(err);
    if (err.code === 'LLM_RATE_LIMITED' && err.retryAt) throw safe;
    if (err.retryable && ctx.attempt < ctx.maxAttempts) throw safe;
    ctx.log.error(
      { err: safe },
      'summarizing failed; continuing without the rest of the summaries',
    );
    return { status: 'degraded', warnings: [warn('summaries_partial', { failed: err.code })] };
  }
};

/** The error as it may be logged: same code, retry hints and safe details, no message or cause. */
function scrub(err: AppError): AppError {
  return new AppError(err.code, 'summary stage error', {
    retryable: err.retryable,
    retryAt: err.retryAt,
    details: err.details as Record<string, unknown> | undefined,
  });
}
