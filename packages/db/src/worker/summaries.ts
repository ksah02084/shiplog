import { eq, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { llmCache } from '../schema';

// Inputs of the `summarizing` stage (METRICS §8.5, §8.6): what to summarize, what is cached, and
// the summaries that narratives and cluster names are built from. Prompt and PR text never leave
// the database through logs; these functions return plain data for the stage to use.

const numbersList = (numbers: readonly number[]) =>
  sql.join(
    numbers.map((n) => sql`${n}`),
    sql`, `,
  );

const toMs = (value: unknown): number => Number(value);

/** Merged PRs of the run to summarize (those credited only to bots are left out), newest merge first. */
export async function getMergedPrsNewestFirst(
  db: Db,
  input: { runId: string; repoId: number },
): Promise<{ number: number; mergedAt: Date }[]> {
  const rows = await db.execute<{ number: number; merged_ms: number }>(sql`
    SELECT rp.pr_number::int AS number, (extract(epoch FROM pr.merged_at) * 1000)::float8 AS merged_ms
    FROM run_prs rp
    JOIN pull_requests pr ON pr.repo_id = ${input.repoId} AND pr.number = rp.pr_number
    WHERE rp.run_id = ${input.runId} AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
      -- A PR credited only to bots is not summarized: it would use up the cap for nothing.
      AND (
        NOT EXISTS (SELECT 1 FROM run_pr_credits c WHERE c.run_id = rp.run_id AND c.pr_number = rp.pr_number)
        OR EXISTS (
          SELECT 1 FROM run_pr_credits c
          JOIN run_person_stats s ON s.run_id = c.run_id AND s.person_id = c.person_id AND NOT s.is_bot
          WHERE c.run_id = rp.run_id AND c.pr_number = rp.pr_number
        )
      )
    ORDER BY pr.merged_at DESC, rp.pr_number DESC
  `);
  return rows.map((row) => ({ number: row.number, mergedAt: new Date(toMs(row.merged_ms)) }));
}

export interface PrSummaryInputRow {
  number: number;
  title: string;
  body: string | null;
  labels: string[];
  additions: number;
  deletions: number;
  changedFiles: number;
  /** Largest changes first. */
  files: { path: string; additions: number; deletions: number }[];
  commitHeadlines: string[];
  issueTitles: string[];
}

const FILES_PER_PR = 50;
const COMMITS_PER_PR = 20;
const ISSUES_PER_PR = 10;

/** Everything a PR summary is built from (METRICS §8.6), for a batch of PR numbers. */
export async function getPrSummaryInputs(
  db: Db,
  input: { repoId: number; numbers: readonly number[] },
): Promise<PrSummaryInputRow[]> {
  if (input.numbers.length === 0) return [];
  const list = numbersList(input.numbers);
  const [prs, files, commits, issues] = await Promise.all([
    db.execute<{
      number: number;
      title: string;
      body: string | null;
      labels: string[];
      additions: number;
      deletions: number;
      changed_files: number;
    }>(sql`
      SELECT number::int AS number, title, body_excerpt AS body, labels, additions::int AS additions,
             deletions::int AS deletions, changed_files::int AS changed_files
      FROM pull_requests WHERE repo_id = ${input.repoId} AND number IN (${list})
    `),
    db.execute<{ pr_number: number; path: string; additions: number; deletions: number }>(sql`
      SELECT pr_number::int AS pr_number, path, additions::int AS additions, deletions::int AS deletions
      FROM (
        SELECT pr_number, path, additions, deletions,
               row_number() OVER (PARTITION BY pr_number ORDER BY additions + deletions DESC, path) AS rn
        FROM pr_files WHERE repo_id = ${input.repoId} AND pr_number IN (${list})
      ) f WHERE rn <= ${FILES_PER_PR}
      ORDER BY pr_number, rn
    `),
    db.execute<{ pr_number: number; headline: string }>(sql`
      SELECT pr_number::int AS pr_number, message_headline AS headline
      FROM (
        SELECT pc.pr_number, pc.message_headline,
               row_number() OVER (PARTITION BY pc.pr_number ORDER BY c.committed_at NULLS LAST, pc.sha) AS rn
        FROM pr_commits pc
        LEFT JOIN commits c ON c.repo_id = pc.repo_id AND c.sha = pc.sha
        WHERE pc.repo_id = ${input.repoId} AND pc.pr_number IN (${list}) AND pc.message_headline IS NOT NULL
      ) x WHERE rn <= ${COMMITS_PER_PR}
      ORDER BY pr_number, rn
    `),
    db.execute<{ pr_number: number; title: string }>(sql`
      SELECT pr_number::int AS pr_number, title
      FROM (
        SELECT l.pr_number, i.title,
               row_number() OVER (PARTITION BY l.pr_number ORDER BY l.issue_number) AS rn
        FROM pr_issue_links l
        JOIN issues i ON i.repo_id = l.repo_id AND i.number = l.issue_number
        WHERE l.repo_id = ${input.repoId} AND l.pr_number IN (${list})
      ) x WHERE rn <= ${ISSUES_PER_PR}
      ORDER BY pr_number, rn
    `),
  ]);
  const rows = new Map<number, PrSummaryInputRow>(
    [...prs].map((pr) => [
      pr.number,
      {
        number: pr.number,
        title: pr.title,
        body: pr.body,
        labels: pr.labels,
        additions: pr.additions,
        deletions: pr.deletions,
        changedFiles: pr.changed_files,
        files: [],
        commitHeadlines: [],
        issueTitles: [],
      },
    ]),
  );
  for (const f of files) {
    rows
      .get(f.pr_number)
      ?.files.push({ path: f.path, additions: f.additions, deletions: f.deletions });
  }
  for (const c of commits) rows.get(c.pr_number)?.commitHeadlines.push(c.headline);
  for (const i of issues) rows.get(i.pr_number)?.issueTitles.push(i.title);
  return input.numbers.flatMap((n) => rows.get(n) ?? []);
}

export interface CachedPrSummary {
  inputHash: string;
  status: 'ok' | 'invalid' | 'refused' | 'error';
}

/** Stored summaries of these PRs for one prompt version and model, by PR number. */
export async function getPrSummaryCache(
  db: Db,
  input: { repoId: number; promptVersion: string; model: string; numbers: readonly number[] },
): Promise<Map<number, CachedPrSummary>> {
  if (input.numbers.length === 0) return new Map();
  const rows = await db.execute<{
    pr_number: number;
    input_hash: string;
    status: CachedPrSummary['status'];
  }>(sql`
    SELECT pr_number::int AS pr_number, input_hash, status::text AS status
    FROM pr_summaries
    WHERE repo_id = ${input.repoId} AND prompt_version = ${input.promptVersion}
      AND model = ${input.model} AND pr_number IN (${numbersList(input.numbers)})
  `);
  return new Map(
    [...rows].map((row) => [row.pr_number, { inputHash: row.input_hash, status: row.status }]),
  );
}

export interface CurrentSummary {
  oneLine: string;
  kind: string;
  areas: string[];
}

/**
 * The newest `ok` summary of each PR for the current prompt version, any model: a provider
 * switch keeps earlier summaries usable (ADR 0004).
 */
export async function getCurrentSummaries(
  db: Db,
  input: { repoId: number; promptVersion: string; numbers: readonly number[] },
): Promise<Map<number, CurrentSummary>> {
  const out = new Map<number, CurrentSummary>();
  if (input.numbers.length === 0) return out;
  const rows = await db.execute<{ pr_number: number; output: unknown }>(sql`
    SELECT DISTINCT ON (pr_number) pr_number::int AS pr_number, output
    FROM pr_summaries
    WHERE repo_id = ${input.repoId} AND prompt_version = ${input.promptVersion}
      AND status = 'ok' AND pr_number IN (${numbersList(input.numbers)})
    ORDER BY pr_number, created_at DESC
  `);
  for (const row of rows) {
    const o = row.output as { one_line?: unknown; kind?: unknown; areas?: unknown } | null;
    if (o && typeof o.one_line === 'string' && typeof o.kind === 'string') {
      const areas = Array.isArray(o.areas) ? o.areas.filter((a) => typeof a === 'string') : [];
      out.set(row.pr_number, { oneLine: o.one_line, kind: o.kind, areas });
    }
  }
  return out;
}

export interface RunClusterRow {
  id: number;
  personId: number | null;
  key: string;
  name: string;
  nameSource: string;
  prNumbers: number[];
  /** Name of the module the cluster belongs to (`run_areas`). */
  moduleName: string;
  /** The key's scope part: `*` and `~` mean none. */
  scope: string | null;
  isOtherWork: boolean;
}

/** The deterministic feature clusters of the run, with their module names. */
export async function getRunClusters(db: Db, runId: string): Promise<RunClusterRow[]> {
  const rows = await db.execute<{
    id: number;
    person_id: number | null;
    key: string;
    name: string;
    name_source: string;
    pr_numbers: number[];
    module_name: string | null;
  }>(sql`
    SELECT c.id::int AS id, c.person_id::int AS person_id, c.key, c.name, c.name_source,
           c.pr_numbers, a.name AS module_name
    FROM run_feature_clusters c
    LEFT JOIN run_areas a ON a.run_id = c.run_id AND a.id = c.area_id
    WHERE c.run_id = ${runId}
    ORDER BY c.id
  `);
  return rows.map((row) => {
    const scope = row.key.slice(row.key.lastIndexOf('|') + 1);
    return {
      id: row.id,
      personId: row.person_id,
      key: row.key,
      name: row.name,
      nameSource: row.name_source,
      prNumbers: row.pr_numbers,
      moduleName: row.module_name ?? '',
      scope: scope === '*' || scope === '~' ? null : scope,
      isOtherWork: scope === '~',
    };
  });
}

export interface NarrativePerson {
  personId: number;
  summarizedPrs: number;
}

/**
 * People with at least `minPrs` credited merged PRs that have a current summary, bots left out;
 * most merged PRs first (then person id), so a cap keeps the people with the most to say.
 */
export async function getNarrativePeople(
  db: Db,
  input: { runId: string; repoId: number; promptVersion: string; minPrs: number },
): Promise<NarrativePerson[]> {
  const rows = await db.execute<{ person_id: number; summarized: number; prs_merged: number }>(sql`
    SELECT cr.person_id::int AS person_id, count(*)::int AS summarized, max(s.prs_merged) AS prs_merged
    FROM run_pr_credits cr
    JOIN run_person_stats s ON s.run_id = cr.run_id AND s.person_id = cr.person_id AND NOT s.is_bot
    JOIN pull_requests pr ON pr.repo_id = ${input.repoId} AND pr.number = cr.pr_number
         AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
    WHERE cr.run_id = ${input.runId}
      AND EXISTS (
        SELECT 1 FROM pr_summaries ps
        WHERE ps.repo_id = ${input.repoId} AND ps.pr_number = cr.pr_number
          AND ps.prompt_version = ${input.promptVersion} AND ps.status = 'ok'
      )
    GROUP BY cr.person_id
    HAVING count(*) >= ${input.minPrs}
    ORDER BY max(s.prs_merged) DESC, cr.person_id
  `);
  return rows.map((row) => ({ personId: row.person_id, summarizedPrs: row.summarized }));
}

export interface PersonNarrativeInputRow {
  stats: {
    prsMerged: number;
    firstContributionMs: number;
    lastContributionMs: number;
    activeWeeks: number;
    prsByKind: Record<string, number>;
  };
  /** Every merged PR credited to the person in this run: what a narrative may cite. */
  creditedPrs: number[];
  /** Credited merged PRs with a current summary, newest first. */
  summarized: { number: number; mergedMs: number; kind: string }[];
}

/** The stats and PR list a person's narrative is built from (METRICS §8.6). */
export async function getPersonNarrativeInput(
  db: Db,
  input: { runId: string; repoId: number; personId: number; promptVersion: string; limit: number },
): Promise<PersonNarrativeInputRow | null> {
  const [stats] = await db.execute<{
    prs_merged: number;
    prs_by_kind: Record<string, number>;
    first_ms: number;
    last_ms: number;
    active_weeks: number;
  }>(sql`
    SELECT prs_merged::int AS prs_merged, prs_by_kind,
           (extract(epoch FROM first_contribution_at) * 1000)::float8 AS first_ms,
           (extract(epoch FROM last_contribution_at) * 1000)::float8 AS last_ms,
           active_weeks::int AS active_weeks
    FROM run_person_stats WHERE run_id = ${input.runId} AND person_id = ${input.personId}
  `);
  if (!stats) return null;
  const credited = await db.execute<{
    number: number;
    merged_ms: number;
    kind: string;
    has_summary: boolean;
  }>(sql`
    SELECT cr.pr_number::int AS number, (extract(epoch FROM pr.merged_at) * 1000)::float8 AS merged_ms,
           rp.kind::text AS kind,
           EXISTS (
             SELECT 1 FROM pr_summaries ps
             WHERE ps.repo_id = ${input.repoId} AND ps.pr_number = cr.pr_number
               AND ps.prompt_version = ${input.promptVersion} AND ps.status = 'ok'
           ) AS has_summary
    FROM run_pr_credits cr
    JOIN run_prs rp ON rp.run_id = cr.run_id AND rp.pr_number = cr.pr_number
    JOIN pull_requests pr ON pr.repo_id = ${input.repoId} AND pr.number = cr.pr_number
         AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
    WHERE cr.run_id = ${input.runId} AND cr.person_id = ${input.personId}
    ORDER BY pr.merged_at DESC, cr.pr_number DESC
  `);
  return {
    stats: {
      prsMerged: stats.prs_merged,
      firstContributionMs: toMs(stats.first_ms),
      lastContributionMs: toMs(stats.last_ms),
      activeWeeks: stats.active_weeks,
      prsByKind: stats.prs_by_kind,
    },
    creditedPrs: [...credited].map((row) => row.number),
    summarized: [...credited]
      .filter((row) => row.has_summary)
      .slice(0, input.limit)
      .map((row) => ({ number: row.number, mergedMs: toMs(row.merged_ms), kind: row.kind })),
  };
}

export interface LlmCacheEntry {
  status: 'ok' | 'invalid' | 'refused' | 'error';
  output: unknown;
  provider: string;
  model: string;
  servedModel: string | null;
}

/** A cached narrative or cluster name by its cache key, or null. */
export async function getLlmCacheEntry(db: Db, cacheKey: string): Promise<LlmCacheEntry | null> {
  const [row] = await db
    .select({
      status: llmCache.status,
      output: llmCache.output,
      provider: llmCache.provider,
      model: llmCache.model,
      servedModel: llmCache.servedModel,
    })
    .from(llmCache)
    .where(eq(llmCache.cacheKey, cacheKey))
    .limit(1);
  return row ?? null;
}
