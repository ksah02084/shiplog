import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import type { Db } from '../client';
import * as schema from '../schema';
import { repoNames, repos, runs } from '../schema';
import { copyRows } from '../write/copy';
import { buildRepo, buildRepoName, buildRun, fakeSha } from './factories';

// A large synthetic repository for query-performance checks (ROADMAP Tasks 11 to 13): 2,000 people
// and 20 bots, 500 weeks, 20,000 merged PRs (some co-authored, some by bots), 40,000 reviews, about
// 200,000 per-person weekly rows and about 120,000 changed files (6 per PR). Every module has a
// directory tree (`src`, `src/lib`, `test`) inside a `packages` container, and one heavy PR has
// 1,500 files, 60 reviews and 40 commits. Built in one transaction with set-based SQL, plus COPY
// for the three biggest tables (`run_person_weekly`, `run_area_person_weekly`, `pr_files`), and
// ANALYZE after each big load. Values are invented but deterministic and consistent: merged PRs and
// substantive reviews of the weekly rows come from the PR and review rows, person totals are sums of
// their weekly rows, an area's attributed lines are what its people's rows add up to, and the
// repository series (`run_repo_weekly`, `run_repo_stats`) are derived from the distinct data, so a
// PR with two credited people or a commit counted for two people appears once, and bots are left
// out of the headline figures. Never used by the e2e suite; run it with `pnpm db:seed:large`.

export const LARGE_OWNER = 'demo';
export const LARGE_NAME = 'shiplog-large';
export const LARGE_REPO_ID = 910_000_002;
export const LARGE_RUN_ID = '01900000-0000-7000-8000-000000000003';

const LARGE_PERSON_BASE = 920_000_000;
const WEEK_MS = 7 * 86_400_000;

export interface LargeSeedOptions {
  people?: number;
  bots?: number;
  weeks?: number;
  prs?: number;
  reviews?: number;
}

export interface LargeSeedResult {
  repoId: number;
  runId: string;
  people: number;
  weeks: number;
  prs: number;
  reviews: number;
  /** Rows of `run_person_weekly`. */
  weeklyRows: number;
}

const FINISHED_AT = new Date('2026-03-02T12:00:00Z');
const MODULES = 40;
/** The container directory (`packages`) that holds the modules: not a module itself. */
export const LARGE_PACKAGES_AREA_ID = MODULES + 1;
/** Directories under module `g` (1-based) take ids from here: `src`, `src/lib`, `test`. */
const DIR_AREA_BASE = 100;
/** The PR with many files, reviews and commits (the PR page's heavy case). */
export const LARGE_HEAVY_PR = 7;
const HEAVY_PR_FILES = 1500;
const HEAVY_PR_REVIEWS = 58;
const HEAVY_PR_COMMITS = 40;
/** Changed files per PR in `pr_files`: two under `src/lib`, two under `src`, one under `test`, and a lockfile or a generated bundle. */
const FILES_PER_PR = 6;
const BOT_BASE_OFFSET = 50_000;
/** Source and test lines of the whole repository: the root's 100 plus every module's own lines. */
const ROOT_OWNERSHIP_LINES = 100 + (MODULES * 2000 + (150 * MODULES * (MODULES + 1)) / 2);

/** Name the seed's session carries, so a test reset can find and stop an orphaned seed. */
export const SEED_APPLICATION_NAME = 'shiplog-seed-large';
/** No single statement of the seed may run longer than this; a bad plan fails fast and clearly. */
const SEED_STATEMENT_TIMEOUT = '90s';
const SEED_LOCK_TIMEOUT = '30s';

type Tx = ReturnType<typeof drizzle<typeof schema>>;
type Conn = Parameters<typeof copyRows>[0];

/**
 * Replaces `demo/shiplog-large` with the large dataset and returns its ids and sizes. Runs in one
 * transaction on one reserved connection, so a failure or a timeout leaves nothing behind and
 * holds no locks. Planner settings are pinned for the transaction: JIT is off (compiling is slow
 * and its trigger depends on cost estimates) and every statement has a timeout. The two biggest
 * tables are generated here and loaded with COPY, which costs far less per row than INSERT ...
 * SELECT.
 */
export async function seedLarge(db: Db, options: LargeSeedOptions = {}): Promise<LargeSeedResult> {
  const conn = await db.$client.reserve();
  try {
    await conn.unsafe('begin');
    try {
      await conn`select set_config('statement_timeout', ${SEED_STATEMENT_TIMEOUT}, true),
        set_config('lock_timeout', ${SEED_LOCK_TIMEOUT}, true), set_config('jit', 'off', true),
        set_config('application_name', ${SEED_APPLICATION_NAME}, true)`;
      // A reserved connection speaks the same protocol as the pool; drizzle and COPY only need that.
      const client = Object.assign(conn, {
        options: db.$client.options,
        parameters: db.$client.parameters,
      }) as unknown as postgres.Sql;
      const tx = drizzle(client, { schema, casing: 'snake_case' });
      const result = await loadLarge(tx, { $client: client }, options);
      await conn.unsafe('commit');
      return result;
    } catch (error) {
      await conn.unsafe('rollback').catch(() => undefined);
      throw error;
    }
  } finally {
    conn.release();
  }
}

/**
 * Runs a bulk load with the table's primary key and plain secondary indexes dropped and rebuilds
 * them after: a sorted index build costs a fraction of one index insert per row. Inside the seed
 * transaction, so a failure restores them. Nothing references these tables' keys.
 */
async function loadWithoutIndexes(db: Tx, table: string, load: () => Promise<void>): Promise<void> {
  const regclass = `public.${table}`;
  const [primary] = await db.execute<{ name: string; def: string }>(sql`
    SELECT conname AS name, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE conrelid = ${regclass}::regclass AND contype = 'p'`);
  const indexes = await db.execute<{ name: string; def: string }>(sql`
    SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = ${regclass}::regclass AND NOT i.indisprimary AND NOT i.indisunique`);
  for (const index of indexes) await db.execute(sql`DROP INDEX ${sql.identifier(index.name)}`);
  if (primary) {
    await db.execute(
      sql`ALTER TABLE ${sql.identifier(table)} DROP CONSTRAINT ${sql.identifier(primary.name)}`,
    );
  }
  await load();
  if (primary) {
    await db.execute(
      sql`ALTER TABLE ${sql.identifier(table)} ADD CONSTRAINT ${sql.identifier(primary.name)} ${sql.raw(primary.def)}`,
    );
  }
  for (const index of indexes) await db.execute(sql.raw(index.def));
}

async function loadLarge(db: Tx, conn: Conn, options: LargeSeedOptions): Promise<LargeSeedResult> {
  const peopleCount = options.people ?? 2000;
  const botCount = options.bots ?? 20;
  const weeks = options.weeks ?? 500;
  const prCount = options.prs ?? 20_000;
  const reviewCount = options.reviews ?? 40_000;
  const lastWeek = new Date(Date.UTC(2026, 2, 2));
  const firstWeek = new Date(lastWeek.getTime() - (weeks - 1) * WEEK_MS).toISOString().slice(0, 10);
  const runId = LARGE_RUN_ID;
  const finishedIso = FINISHED_AT.toISOString();

  await db.delete(repos).where(eq(repos.id, LARGE_REPO_ID));
  await db.delete(repos).where(
    inArray(
      repos.id,
      COMPANIONS.map((companion) => companion.id),
    ),
  );
  await db.execute(sql`
    DELETE FROM people
    WHERE github_user_id BETWEEN ${LARGE_PERSON_BASE} AND ${LARGE_PERSON_BASE + 99_999}`);

  await db.insert(repos).values(
    buildRepo({
      id: LARGE_REPO_ID,
      nodeId: `R_${LARGE_REPO_ID}`,
      owner: LARGE_OWNER,
      name: LARGE_NAME,
      description: 'A large synthetic repository for query performance checks.',
      ghCreatedAt: new Date('2016-09-01T00:00:00Z'),
    }),
  );
  await db.insert(repoNames).values(
    buildRepoName({
      repoId: LARGE_REPO_ID,
      ownerLower: LARGE_OWNER,
      nameLower: LARGE_NAME,
      lastSeenAt: FINISHED_AT,
    }),
  );
  await db.insert(runs).values(
    buildRun({
      id: runId,
      repoId: LARGE_REPO_ID,
      requestedOwner: LARGE_OWNER,
      requestedName: LARGE_NAME,
      requestedKey: `${LARGE_OWNER}/${LARGE_NAME}`,
      status: 'ready',
      headSha: fakeSha(0xbadf00d),
      githubSyncedAt: FINISHED_AT,
      ownershipMethod: 'full',
      ownershipCoverage: 1,
      createdAt: new Date(FINISHED_AT.getTime() - 3_600_000),
      startedAt: new Date(FINISHED_AT.getTime() - 3_000_000),
      finishedAt: FINISHED_AT,
    }),
  );

  await db.execute(sql`
    INSERT INTO people (kind, github_user_id, login, display_name)
    SELECT 'user', ${LARGE_PERSON_BASE} + g, 'large-user-' || g, 'Large User ' || g
    FROM generate_series(1, ${peopleCount}) g`);
  await db.execute(sql`
    INSERT INTO people (kind, github_user_id, login, display_name)
    SELECT 'bot', ${LARGE_PERSON_BASE + BOT_BASE_OFFSET} + g, 'large-bot-' || g || '[bot]',
           'large-bot-' || g || '[bot]'
    FROM generate_series(1, ${botCount}::int) g`);
  await db.execute(sql`ANALYZE people`);

  // Person p (1-based) joins in some week and is then active in about three weeks in ten. Bots
  // are active in every other week. Merged PRs and reviews are filled in from the PR and review
  // rows below, so they start at zero here.
  const roster = await db.execute<{ id: string; kind: string; github_user_id: string }>(sql`
    SELECT id::text, kind::text, github_user_id::text FROM people
    WHERE github_user_id BETWEEN ${LARGE_PERSON_BASE + 1} AND ${LARGE_PERSON_BASE + BOT_BASE_OFFSET + botCount}
    ORDER BY id`);
  const weekDates = Array.from({ length: weeks }, (_, w) =>
    new Date(Date.parse(firstWeek) + w * WEEK_MS).toISOString().slice(0, 10),
  );
  function* weeklyRows() {
    for (const person of roster) {
      const isBot = person.kind === 'bot';
      const g = Number(person.github_user_id) - LARGE_PERSON_BASE;
      const joinsAt = (g * 7) % Math.max(1, weeks - 20);
      for (let w = 0; w < weeks; w += 1) {
        if (!isBot && w < joinsAt) continue;
        const h = (g * 2_654_435_761 + w * 40_503) % 100_000;
        if (isBot ? h % 2 !== 0 : h % 100 >= 30) continue;
        yield [
          runId,
          person.id,
          weekDates[w],
          1 + (h % 9),
          10 + (h % 400),
          3 + (h % 120),
          5 + (h % 200),
          8 + (h % 300),
          h % 20,
          h % 3,
          h % 2,
          0,
          0,
        ];
      }
    }
  }
  await loadWithoutIndexes(db, 'run_person_weekly', () =>
    copyRows(
      conn,
      'run_person_weekly',
      [
        'run_id',
        'person_id',
        'week',
        'commits',
        'lines_added_effective',
        'lines_deleted_effective',
        'surviving_lines',
        'lines_added_ownership',
        'churn_lines',
        'prs_opened',
        'first_responses',
        'issues_closed',
        'issues_closed_weighted',
      ],
      weeklyRows(),
    ),
  );
  await db.execute(sql`ANALYZE run_person_weekly`);

  // Pull requests: every 17th is by a bot; every 5th human one is co-authored by another person.
  // The first person (`large-user-1`) is the heavy one: every 50th PR is theirs (about 400 of
  // 20,000), so their profile exceeds the 300-row cap of the PR table.
  await db.execute(sql`
    INSERT INTO pull_requests (repo_id, number, gh_id, node_id, title, state, author_person_id,
      merged_by_person_id, created_at, updated_at_gh, merged_at, closed_at, base_ref, additions,
      deletions, changed_files)
    SELECT ${LARGE_REPO_ID}, t.g, 6000000000 + t.g, 'PR_large_' || t.g, 'feat: change number ' || t.g,
           'merged', a.id, mb.id, t.m - interval '2 days', t.m, t.m, t.m, 'main', 40, 10, 3
    FROM (
      SELECT g, ${firstWeek}::timestamptz + (g::float8 / ${prCount} * ${weeks - 1} * 7 - 1) * interval '1 day' AS m,
             CASE WHEN g % 17 = 0
               THEN ${LARGE_PERSON_BASE + BOT_BASE_OFFSET} + 1 + (g / 17) % ${botCount}::int
               WHEN g % 50 = 1 THEN ${LARGE_PERSON_BASE} + 1
               ELSE ${LARGE_PERSON_BASE} + 1 + (g * 7919) % ${peopleCount}::int
             END AS author_user_id
      FROM generate_series(1, ${prCount}::int) g
    ) t
    JOIN people a ON a.github_user_id = t.author_user_id
    JOIN people mb ON mb.github_user_id = ${LARGE_PERSON_BASE} + 1 + (t.g * 13) % ${peopleCount}::int`);
  await db.execute(sql`
    INSERT INTO run_prs (run_id, pr_number, kind, kind_source, primary_area_id, module_area_ids,
      lines_effective, is_reverted)
    SELECT ${runId}::uuid, g, (ARRAY['feat','fix','refactor','chore','docs','test','perf','other'])[1 + g % 8]::pr_kind,
           'conventional_title', 1 + g % ${MODULES}, ARRAY[1 + g % ${MODULES}], 50 + g % 500, g % 97 = 0
    FROM generate_series(1, ${prCount}::int) g`);
  await db.execute(sql`
    INSERT INTO run_pr_credits (run_id, pr_number, person_id, role)
    SELECT ${runId}::uuid, number, author_person_id, 'author'
    FROM pull_requests WHERE repo_id = ${LARGE_REPO_ID}`);
  await db.execute(sql`
    INSERT INTO run_pr_credits (run_id, pr_number, person_id, role)
    SELECT ${runId}::uuid, pr.number, co.id, 'coauthor'
    FROM pull_requests pr
    JOIN people co ON co.github_user_id = ${LARGE_PERSON_BASE} + 1 + (pr.number * 104729 + 17) % ${peopleCount}::int
    WHERE pr.repo_id = ${LARGE_REPO_ID} AND pr.number % 17 <> 0 AND pr.number % 5 = 0
    ON CONFLICT DO NOTHING`);
  await db.execute(sql`
    INSERT INTO pr_summaries (repo_id, pr_number, prompt_version, provider, model, input_hash, status, output)
    SELECT ${LARGE_REPO_ID}, g, 'pr-summary@1', 'seed', 'seed-fast', 'h' || g, 'ok',
           jsonb_build_object('one_line', 'Large change ' || g, 'kind', 'feat', 'areas', '[]'::jsonb)
    FROM generate_series((${prCount} - 4000)::int, ${prCount}::int) g`);

  await insertPrFilesAndCommits(db, conn, prCount);

  await db.execute(sql`ANALYZE pull_requests`);
  await db.execute(sql`ANALYZE run_prs`);

  // Reviews: two per PR on the first half of the PRs, by humans other than the author. The heavy
  // person reviews every 50th PR of the first wave (about 400 distinct PRs). The reviewer
  // of the second review of a PR differs from the first; all are substantive except every fourth.
  await db.execute(sql`
    INSERT INTO pr_reviews (gh_id, repo_id, pr_number, reviewer_person_id, state, submitted_at,
      inline_comment_count, body_length, is_substantive)
    SELECT 7000000000 + r.n, ${LARGE_REPO_ID}, pr.number, p.id, 'commented',
           pr.merged_at - interval '1 day', 2, 80, r.n % 4 <> 0
    FROM generate_series(1, ${reviewCount}::int) r(n)
    JOIN pull_requests pr ON pr.repo_id = ${LARGE_REPO_ID} AND pr.number = 1 + (r.n - 1) % ${prCount}::int
    JOIN people p ON p.github_user_id = ${LARGE_PERSON_BASE} + 1
                   + CASE WHEN r.n <= ${prCount}::int AND r.n % 50 = 3 THEN 0
                          ELSE (pr.number * 31 + (r.n / ${prCount}::int + 1) * 7919) % ${peopleCount}::int END
    WHERE p.id IS DISTINCT FROM pr.author_person_id`);
  // The heavy PR has many more reviews (a mix of states), each by a different person.
  await db.execute(sql`
    INSERT INTO pr_reviews (gh_id, repo_id, pr_number, reviewer_person_id, state, submitted_at,
      inline_comment_count, body_length, is_substantive)
    SELECT 7500000000 + r.i, ${LARGE_REPO_ID}, pr.number, p.id,
           (ARRAY['commented','approved','changes_requested'])[1 + r.i % 3]::review_state,
           pr.merged_at - interval '1 hour' * (60 - r.i), CASE WHEN r.i % 3 = 1 THEN 0 ELSE 2 END,
           CASE WHEN r.i % 3 = 1 THEN 0 ELSE 90 END, r.i % 3 <> 1
    FROM generate_series(1, ${HEAVY_PR_REVIEWS}) r(i)
    JOIN pull_requests pr ON pr.repo_id = ${LARGE_REPO_ID} AND pr.number = ${LARGE_HEAVY_PR}
    JOIN people p ON p.github_user_id = ${LARGE_PERSON_BASE} + 100 + r.i
    WHERE p.id IS DISTINCT FROM pr.author_person_id`);

  await db.execute(sql`ANALYZE pr_reviews`);
  await db.execute(sql`ANALYZE run_pr_credits`);

  // Closed issues: every 20th PR closes one, linked to it (METRICS 4.4).
  await db.execute(sql`
    INSERT INTO issues (repo_id, number, gh_id, title, state, state_reason, created_at, closed_at,
      updated_at_gh, comment_count, reaction_count, participant_count)
    SELECT ${LARGE_REPO_ID}, 100000 + number, 8000000000 + number, 'Issue for change ' || number,
           'closed', 'completed', merged_at - interval '5 days', merged_at + interval '1 hour',
           merged_at + interval '1 hour', number % 7, number % 4, 1 + number % 3
    FROM pull_requests WHERE repo_id = ${LARGE_REPO_ID} AND number % 20 = 0`);
  await db.execute(sql`
    INSERT INTO pr_issue_links (repo_id, pr_number, issue_number)
    SELECT ${LARGE_REPO_ID}, number, 100000 + number
    FROM pull_requests WHERE repo_id = ${LARGE_REPO_ID} AND number % 20 = 0`);
  // Weekly merged PRs and substantive reviews per person come from the credit and review rows.
  await db.execute(sql`
    INSERT INTO run_person_weekly (run_id, person_id, week, prs_merged, prs_merged_feat,
      prs_merged_fix, prs_merged_refactor, prs_merged_perf, prs_merged_test, prs_merged_docs,
      prs_merged_chore, prs_merged_other)
    SELECT ${runId}::uuid, c.person_id, date_trunc('week', pr.merged_at)::date, count(*)::int,
           (count(*) FILTER (WHERE rp.kind = 'feat'))::int, (count(*) FILTER (WHERE rp.kind = 'fix'))::int,
           (count(*) FILTER (WHERE rp.kind = 'refactor'))::int, (count(*) FILTER (WHERE rp.kind = 'perf'))::int,
           (count(*) FILTER (WHERE rp.kind = 'test'))::int, (count(*) FILTER (WHERE rp.kind = 'docs'))::int,
           (count(*) FILTER (WHERE rp.kind = 'chore'))::int, (count(*) FILTER (WHERE rp.kind = 'other'))::int
    FROM run_pr_credits c
    JOIN run_prs rp ON rp.run_id = c.run_id AND rp.pr_number = c.pr_number
    JOIN pull_requests pr ON pr.repo_id = ${LARGE_REPO_ID} AND pr.number = c.pr_number
    WHERE c.run_id = ${runId}::uuid
    GROUP BY 2, 3
    ON CONFLICT (run_id, person_id, week) DO UPDATE SET prs_merged = excluded.prs_merged,
      prs_merged_feat = excluded.prs_merged_feat, prs_merged_fix = excluded.prs_merged_fix,
      prs_merged_refactor = excluded.prs_merged_refactor, prs_merged_perf = excluded.prs_merged_perf,
      prs_merged_test = excluded.prs_merged_test, prs_merged_docs = excluded.prs_merged_docs,
      prs_merged_chore = excluded.prs_merged_chore, prs_merged_other = excluded.prs_merged_other`);
  // Issues the credited PRs closed, in the week of the merge, weighted by engagement (METRICS 4.4).
  await db.execute(sql`
    INSERT INTO run_person_weekly (run_id, person_id, week, issues_closed, issues_closed_weighted)
    SELECT ${runId}::uuid, c.person_id, date_trunc('week', pr.merged_at)::date, count(*)::int,
           sum(least(5, 1 + ln(1 + i.comment_count + i.reaction_count + greatest(0, i.participant_count - 1)) / ln(2)))
    FROM run_pr_credits c
    JOIN pull_requests pr ON pr.repo_id = ${LARGE_REPO_ID} AND pr.number = c.pr_number
    JOIN pr_issue_links l ON l.repo_id = pr.repo_id AND l.pr_number = pr.number
    JOIN issues i ON i.repo_id = l.repo_id AND i.number = l.issue_number
    WHERE c.run_id = ${runId}::uuid
    GROUP BY 2, 3
    ON CONFLICT (run_id, person_id, week) DO UPDATE SET issues_closed = excluded.issues_closed,
      issues_closed_weighted = excluded.issues_closed_weighted`);
  await db.execute(sql`
    INSERT INTO run_person_weekly (run_id, person_id, week, reviews_substantive)
    SELECT ${runId}::uuid, reviewer_person_id, date_trunc('week', submitted_at)::date, count(*)::int
    FROM pr_reviews
    WHERE repo_id = ${LARGE_REPO_ID} AND is_substantive
    GROUP BY 2, 3
    ON CONFLICT (run_id, person_id, week) DO UPDATE SET reviews_substantive = excluded.reviews_substantive`);

  await db.execute(sql`
    INSERT INTO run_person_stats (run_id, person_id, is_bot, commits, lines_added_effective,
      lines_deleted_effective, lines_added_raw, lines_deleted_raw, lines_excluded, lines_by_class,
      lines_added_ownership, surviving_lines, survival_rate, surviving_share, churn_lines_self,
      churn_lines_others, churn_rate, commits_reverted, files_touched, modules_touched,
      modules_top_owner, modules_sole_knowledge, prs_opened, prs_merged, prs_by_kind,
      pr_median_hours_to_merge, issues_closed, issues_closed_weighted, reviews_substantive,
      reviews_approval_only, reviews_total, prs_reviewed, authors_reviewed, first_responses,
      median_first_response_hours, first_contribution_at, last_contribution_at, tenure_days,
      active_weeks, active_week_ratio)
    SELECT ${runId}::uuid, a.person_id, p.kind = 'bot', a.commits, a.added, a.deleted, a.added * 1.1,
           a.deleted * 1.1, '{}'::jsonb, jsonb_build_object('source', a.added * 0.7, 'test', a.added * 0.3),
           a.owned, a.surviving,
           CASE WHEN a.owned >= 50 THEN least(1, a.surviving / a.owned) END,
           CASE WHEN p.kind = 'bot' THEN 0 ELSE a.surviving / sum(a.surviving) FILTER (WHERE p.kind <> 'bot') OVER () END,
           a.churn * 0.5, a.churn * 0.5, 0.05, 0,
           a.active_weeks, 1 + a.active_weeks % 5, 0, 0, a.opened, a.prs,
           jsonb_strip_nulls(jsonb_build_object('feat', nullif(a.feat, 0), 'fix', nullif(a.fix, 0),
             'refactor', nullif(a.refactor, 0), 'perf', nullif(a.perf, 0), 'test', nullif(a.test, 0),
             'docs', nullif(a.docs, 0), 'chore', nullif(a.chore, 0), 'other', nullif(a.other, 0))),
           24, a.issues, a.issues_weighted, a.reviews, 0, a.reviews, a.reviews, least(a.reviews, 20), a.first_responses, 6,
           a.first_week::timestamptz, a.last_week::timestamptz,
           (a.last_week - a.first_week) + 1, a.active_weeks,
           a.active_weeks::real / (((a.last_week - a.first_week) / 7) + 1)
    FROM (
      SELECT person_id, sum(commits)::int AS commits, sum(lines_added_effective) AS added,
             sum(lines_deleted_effective) AS deleted, sum(lines_added_ownership) AS owned,
             sum(surviving_lines) AS surviving, sum(churn_lines) AS churn,
             sum(prs_opened)::int AS opened, sum(prs_merged)::int AS prs,
             sum(prs_merged_feat)::int AS feat, sum(prs_merged_fix)::int AS fix,
             sum(prs_merged_refactor)::int AS refactor, sum(prs_merged_perf)::int AS perf,
             sum(prs_merged_test)::int AS test, sum(prs_merged_docs)::int AS docs,
             sum(prs_merged_chore)::int AS chore, sum(prs_merged_other)::int AS other,
             sum(issues_closed)::int AS issues, sum(issues_closed_weighted) AS issues_weighted,
             sum(reviews_substantive)::int AS reviews,
             sum(first_responses)::int AS first_responses, count(*)::int AS active_weeks,
             min(week) AS first_week, max(week) AS last_week
      FROM run_person_weekly WHERE run_id = ${runId}::uuid GROUP BY person_id
    ) a
    JOIN people p ON p.id = a.person_id`);

  // Areas: the root and one module per `g`, each module's own files 2,000 + 150 g lines; the root's
  // subtree holds them all.
  await db.execute(sql`
    INSERT INTO run_areas (run_id, id, path, parent_id, depth, name, is_module, module_kind,
      file_count, files_by_class, ownership_lines, module_ownership_lines,
      surviving_attributed_lines, contributors, commits, lines_added_effective,
      lines_deleted_effective, first_activity_at, last_activity_at, bus_factor, top_owner_person_id,
      top_owner_share, top_owner_last_active_at, risk, ownership_coverage)
    SELECT ${runId}::uuid, g, CASE WHEN g = 0 THEN '' ELSE 'packages/module-' || g END,
           CASE WHEN g = 0 THEN NULL ELSE ${LARGE_PACKAGES_AREA_ID}::int END, CASE WHEN g = 0 THEN 0 ELSE 2 END,
           CASE WHEN g = 0 THEN 'shiplog-large' ELSE 'module-' || g END, true,
           (CASE WHEN g = 0 THEN 'root' ELSE 'manifest' END)::module_kind,
           50, '{}'::jsonb,
           CASE WHEN g = 0 THEN ${ROOT_OWNERSHIP_LINES} ELSE 2000 + g * 150 END,
           CASE WHEN g = 0 THEN 100 ELSE 2000 + g * 150 END, 3500, 40, 800,
           9000, 3000, ${firstWeek}::timestamptz, ${finishedIso}::timestamptz,
           1 + g % 4,
           (SELECT id FROM people WHERE github_user_id = ${LARGE_PERSON_BASE} + 1 + (g * 31) % ${peopleCount}::int),
           0.4 + (g % 5) * 0.1, ${finishedIso}::timestamptz,
           (CASE WHEN g % 9 = 3 THEN 'single_owner' ELSE 'none' END)::area_risk, 1
    FROM generate_series(0, ${MODULES}) g`);
  // The `packages` container holds every module: a plain directory whose subtree is all of them.
  await db.execute(sql`
    INSERT INTO run_areas (run_id, id, path, parent_id, depth, name, is_module, file_count,
      files_by_class, ownership_lines, surviving_attributed_lines, contributors, commits,
      lines_added_effective, lines_deleted_effective, first_activity_at, last_activity_at,
      top_owner_person_id, top_owner_share, top_owner_last_active_at, risk, ownership_coverage)
    SELECT ${runId}::uuid, ${LARGE_PACKAGES_AREA_ID}, 'packages', 0, 1, 'packages', false,
           ${MODULES} * 50, '{}'::jsonb, ${ROOT_OWNERSHIP_LINES - 100}, ${MODULES} * 3500,
           ${peopleCount}, 9000, 9000, 3000, ${firstWeek}::timestamptz, ${finishedIso}::timestamptz,
           (SELECT id FROM people WHERE github_user_id = ${LARGE_PERSON_BASE} + 1), 0.05,
           ${finishedIso}::timestamptz, 'none', 1`);
  // Fresh statistics on everything the next statements join, so no plan rests on a guess.
  await db.execute(sql`ANALYZE run_person_weekly`);
  await db.execute(sql`ANALYZE run_person_stats`);
  await db.execute(sql`ANALYZE run_areas`);
  // Profile data (Task 12): per-person area rows (the root and a home module), person feature
  // clusters, closed issues and a few narratives, so the person reads have realistic volume. A
  // person's home module is `1 + g % MODULES`; the weekly rows mirror their weekly activity.
  const personWeeks = await db.execute<{
    person_id: string;
    week: string;
    commits: number;
    prs_merged: number;
    lines_added_effective: number;
    lines_deleted_effective: number;
    home: number;
  }>(sql`
    SELECT w.person_id::text, w.week::text, w.commits, w.prs_merged, w.lines_added_effective,
           w.lines_deleted_effective,
           1 + (coalesce(p.github_user_id, 0) - ${LARGE_PERSON_BASE})::int % ${MODULES} AS home
    FROM run_person_weekly w
    JOIN people p ON p.id = w.person_id
    WHERE w.run_id = ${runId}::uuid
    ORDER BY w.person_id, w.week`);
  // Rows in primary-key order (person, area, week): the root first, then the home module.
  function* areaWeeklyRows() {
    let start = 0;
    while (start < personWeeks.length) {
      let end = start;
      while (
        end < personWeeks.length &&
        personWeeks[end]?.person_id === personWeeks[start]?.person_id
      )
        end += 1;
      for (const area of ['root', 'home'] as const) {
        for (let i = start; i < end; i += 1) {
          const r = personWeeks[i];
          if (!r) continue;
          yield [
            runId,
            r.person_id,
            area === 'root' ? 0 : r.home,
            r.week,
            r.commits,
            r.prs_merged,
            r.lines_added_effective,
            r.lines_deleted_effective,
          ];
        }
      }
      start = end;
    }
  }
  await loadWithoutIndexes(db, 'run_area_person_weekly', () =>
    copyRows(
      conn,
      'run_area_person_weekly',
      [
        'run_id',
        'person_id',
        'area_id',
        'week',
        'commits',
        'prs_merged',
        'lines_added_effective',
        'lines_deleted_effective',
      ],
      areaWeeklyRows(),
    ),
  );
  await db.execute(sql`ANALYZE run_area_person_weekly`);
  // Surviving lines: each human holds part of their home module, in proportion to what they wrote
  // (weights differ, so shares vary from person to person), and the root holds the same lines.
  // A share is the lines over all the area's source and test lines (METRICS 7.1).
  await db.execute(sql`
    INSERT INTO run_area_person_stats (run_id, area_id, person_id, surviving_lines, surviving_share,
      lines_added_effective, lines_deleted_effective, commits, prs_merged, first_at, last_at)
    WITH weight AS (
      SELECT w.person_id, 1 + (p.github_user_id - ${LARGE_PERSON_BASE})::int % ${MODULES} AS home,
             sum(w.surviving_lines) AS written
      FROM run_person_weekly w
      JOIN people p ON p.id = w.person_id AND p.kind <> 'bot'
      WHERE w.run_id = ${runId}::uuid
      GROUP BY w.person_id, p.github_user_id
    ),
    held AS (
      SELECT wt.person_id, wt.home,
             0.9 * a.module_ownership_lines * (wt.written + 1) / sum(wt.written + 1) OVER (PARTITION BY wt.home) AS lines
      FROM weight wt
      JOIN run_areas a ON a.run_id = ${runId}::uuid AND a.id = wt.home
    )
    SELECT ${runId}::uuid, w.area_id, w.person_id, h.lines, least(1, h.lines / a.ownership_lines),
           sum(w.lines_added_effective), sum(w.lines_deleted_effective), sum(w.commits)::int,
           sum(w.prs_merged)::int, min(w.week)::timestamptz, max(w.week)::timestamptz
    FROM run_area_person_weekly w
    JOIN held h ON h.person_id = w.person_id
    JOIN run_areas a ON a.run_id = w.run_id AND a.id = w.area_id
    WHERE w.run_id = ${runId}::uuid
    GROUP BY w.area_id, w.person_id, h.lines, a.ownership_lines`);
  // The person's share of current code is their share of the whole repository.
  await db.execute(sql`
    UPDATE run_person_stats s SET surviving_share = r.surviving_share
    FROM run_area_person_stats r
    WHERE s.run_id = ${runId}::uuid AND r.run_id = s.run_id AND r.person_id = s.person_id
      AND r.area_id = 0`);
  await insertDirectoryTree(db, runId);
  await insertPackagesStats(db, runId);
  // Attributed lines are what the people's rows add up to, bots included (as the real ownership
  // stage computes them), so an area's owners table sums to them.
  await db.execute(sql`
    UPDATE run_areas a SET surviving_attributed_lines = coalesce(
      (SELECT sum(s.surviving_lines) FROM run_area_person_stats s
       WHERE s.run_id = a.run_id AND s.area_id = a.id), 0)
    WHERE a.run_id = ${runId}::uuid`);
  await db.execute(sql`
    INSERT INTO run_feature_clusters (run_id, id, person_id, area_id, key, name, name_source,
      pr_numbers, kind_counts, first_merged_at, last_merged_at)
    SELECT ${runId}::uuid, 1000 + row_number() OVER (), person_id, area_id,
           'p' || person_id || ':' || area_id, 'Work in module-' || area_id, 'fallback', numbers,
           jsonb_build_object('feat', cardinality(numbers)), first_at, last_at
    FROM (
      SELECT c.person_id, rp.primary_area_id AS area_id, array_agg(c.pr_number ORDER BY c.pr_number) AS numbers,
             min(pr.merged_at) AS first_at, max(pr.merged_at) AS last_at,
             row_number() OVER (PARTITION BY c.person_id ORDER BY count(*) DESC, rp.primary_area_id) AS rank
      FROM run_pr_credits c
      JOIN run_prs rp ON rp.run_id = c.run_id AND rp.pr_number = c.pr_number
      JOIN pull_requests pr ON pr.repo_id = ${LARGE_REPO_ID} AND pr.number = c.pr_number
      WHERE c.run_id = ${runId}::uuid
      GROUP BY c.person_id, rp.primary_area_id
      HAVING count(*) >= 2
    ) grouped
    WHERE rank <= 12`);
  await db.execute(sql`
    INSERT INTO run_person_narratives (run_id, person_id, llm_cache_key, prompt_version, provider,
      model, narrative, claims_total, claims_dropped)
    SELECT ${runId}::uuid, person_id, 'large-' || person_id, 'person-narrative@1', 'seed', 'seed-smart',
           jsonb_build_object('headline', jsonb_build_object('text', 'Shipped many changes.', 'prs', jsonb_build_array(first_pr)),
                              'themes', '[]'::jsonb, 'notable', '[]'::jsonb), 1, 0
    FROM (
      SELECT person_id, min(pr_number) AS first_pr FROM run_pr_credits
      WHERE run_id = ${runId}::uuid GROUP BY person_id ORDER BY count(*) DESC LIMIT 50
    ) top`);

  // The repository series, from the distinct data. Commits: a tenth of the humans weekly
  // commits are shared with a co-author and appear in two persons' rows, so they count once.
  await db.execute(sql`ANALYZE run_area_person_stats`);
  await db.execute(sql`
    INSERT INTO run_repo_weekly (run_id, week, commits, prs_merged, lines_added_effective,
      lines_deleted_effective, issues_closed, reviews_substantive, contributors)
    WITH human AS (
      SELECT person_id FROM run_person_stats WHERE run_id = ${runId}::uuid AND NOT is_bot
    ),
    prs AS (
      SELECT date_trunc('week', pr.merged_at)::date AS week, count(DISTINCT pr.number) AS n
      FROM pull_requests pr
      JOIN run_pr_credits c ON c.run_id = ${runId}::uuid AND c.pr_number = pr.number
      JOIN human h ON h.person_id = c.person_id
      WHERE pr.repo_id = ${LARGE_REPO_ID}
      GROUP BY 1
    ),
    closed AS (
      SELECT date_trunc('week', pr.merged_at)::date AS week, count(DISTINCT l.issue_number) AS n
      FROM pull_requests pr
      JOIN run_pr_credits c ON c.run_id = ${runId}::uuid AND c.pr_number = pr.number
      JOIN human h ON h.person_id = c.person_id
      JOIN pr_issue_links l ON l.repo_id = pr.repo_id AND l.pr_number = pr.number
      WHERE pr.repo_id = ${LARGE_REPO_ID}
      GROUP BY 1
    ),
    reviews AS (
      SELECT date_trunc('week', r.submitted_at)::date AS week, count(*) AS n
      FROM pr_reviews r
      JOIN human h ON h.person_id = r.reviewer_person_id
      WHERE r.repo_id = ${LARGE_REPO_ID} AND r.is_substantive
      GROUP BY 1
    ),
    people AS (
      SELECT w.week, sum(w.commits) AS commits, sum(w.commits) / 10 AS shared,
             sum(w.lines_added_effective) AS added, sum(w.lines_deleted_effective) AS deleted,
             count(*) AS contributors
      FROM run_person_weekly w
      JOIN human h ON h.person_id = w.person_id
      WHERE w.run_id = ${runId}::uuid
      GROUP BY w.week
    )
    SELECT ${runId}::uuid, p.week, (p.commits - p.shared)::int, coalesce(prs.n, 0)::int,
           p.added, p.deleted, coalesce(closed.n, 0)::int, coalesce(reviews.n, 0)::int,
           p.contributors::int
    FROM people p
    LEFT JOIN prs ON prs.week = p.week
    LEFT JOIN closed ON closed.week = p.week
    LEFT JOIN reviews ON reviews.week = p.week`);

  await db.execute(sql`
    INSERT INTO run_feature_clusters (run_id, id, person_id, area_id, key, name, name_source,
      pr_numbers, kind_counts, first_merged_at, last_merged_at)
    SELECT ${runId}::uuid, g, NULL, 1 + g % ${MODULES}, 'k' || g, 'Feature cluster ' || g,
           'fallback', ARRAY[g, g + 100, g + 200], '{"feat": 3}'::jsonb,
           ${finishedIso}::timestamptz - interval '30 days', ${finishedIso}::timestamptz
    FROM generate_series(1, 12) g`);

  // Totals: counts are the distinct, non-bot series; lines include the bots (METRICS 2.3).
  await db.execute(sql`
    INSERT INTO run_repo_stats (run_id, contributors, bots_excluded, unlinked_people, commits,
      lines_added_effective, lines_deleted_effective, lines_excluded, lines_by_class,
      ownership_lines_total, surviving_lines_attributed, prs_merged, prs_by_kind,
      reviews_substantive, issues_closed, first_commit_at, last_commit_at, modules_count,
      modules_at_risk, head_files_by_class)
    SELECT ${runId}::uuid,
           (SELECT count(*) FROM run_person_stats WHERE run_id = ${runId}::uuid AND NOT is_bot),
           (SELECT count(*) FROM run_person_stats WHERE run_id = ${runId}::uuid AND is_bot),
           0,
           (SELECT sum(commits) FROM run_repo_weekly WHERE run_id = ${runId}::uuid),
           (SELECT sum(lines_added_effective) FROM run_person_stats WHERE run_id = ${runId}::uuid),
           (SELECT sum(lines_deleted_effective) FROM run_person_stats WHERE run_id = ${runId}::uuid),
           '{}'::jsonb, '{}'::jsonb, ${ROOT_OWNERSHIP_LINES},
           (SELECT sum(surviving_lines) FROM run_person_stats WHERE run_id = ${runId}::uuid AND NOT is_bot),
           (SELECT sum(prs_merged) FROM run_repo_weekly WHERE run_id = ${runId}::uuid),
           (SELECT coalesce(jsonb_object_agg(kind, n), '{}'::jsonb) FROM (
              SELECT rp.kind::text AS kind, count(DISTINCT rp.pr_number) AS n
              FROM run_prs rp
              JOIN run_pr_credits c ON c.run_id = rp.run_id AND c.pr_number = rp.pr_number
              JOIN run_person_stats ps ON ps.run_id = c.run_id AND ps.person_id = c.person_id AND NOT ps.is_bot
              WHERE rp.run_id = ${runId}::uuid
              GROUP BY 1) kinds),
           (SELECT sum(reviews_substantive) FROM run_repo_weekly WHERE run_id = ${runId}::uuid),
           (SELECT sum(issues_closed) FROM run_repo_weekly WHERE run_id = ${runId}::uuid),
           (SELECT min(first_contribution_at) FROM run_person_stats WHERE run_id = ${runId}::uuid),
           (SELECT max(last_contribution_at) FROM run_person_stats WHERE run_id = ${runId}::uuid),
           ${MODULES + 1},
           (SELECT count(*) FROM run_areas WHERE run_id = ${runId}::uuid AND risk <> 'none'),
           '{}'::jsonb`);

  await db.update(repos).set({ currentRunId: runId }).where(eq(repos.id, LARGE_REPO_ID));
  await insertCompanionRepos(db, runId);
  await db.execute(sql`ANALYZE`);
  const [{ n } = { n: 0 }] = [
    ...(await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM run_person_weekly WHERE run_id = ${runId}::uuid`,
    )),
  ];
  return {
    repoId: LARGE_REPO_ID,
    runId,
    people: peopleCount,
    weeks,
    prs: prCount,
    reviews: reviewCount,
    weeklyRows: n,
  };
}

/** Small repositories the busiest people also work in, so a profile spans several (Task 15). */
const COMPANIONS = [
  { n: 1, isPrivate: false },
  { n: 2, isPrivate: false },
  { n: 3, isPrivate: false },
  { n: 4, isPrivate: true },
].map(({ n, isPrivate }) => ({
  id: 910_000_020 + n,
  runId: `01900000-0000-7000-8000-0000000000${20 + n}`,
  name: `${LARGE_NAME}-${isPrivate ? 'private' : `ext-${n}`}`,
  isPrivate,
}));
/** Busiest people copied into each companion repository. */
const COMPANION_PEOPLE = 25;

/** Copies the rows of `table` matching `where` to `runId`, every other column unchanged. */
async function cloneRunRows(
  db: Tx,
  table: string,
  columns: readonly { column_name: string }[],
  runId: string,
  where: ReturnType<typeof sql>,
) {
  const names = sql.join(
    columns.map((column) => sql.identifier(column.column_name)),
    sql`, `,
  );
  const values = sql.join(
    columns.map((column) =>
      column.column_name === 'run_id' ? sql`${runId}::uuid` : sql.identifier(column.column_name),
    ),
    sql`, `,
  );
  await db.execute(
    sql`INSERT INTO ${sql.identifier(table)} (${names}) SELECT ${values} FROM ${sql.identifier(table)} WHERE ${where}`,
  );
}

/**
 * Three public repositories and one private one, each a live run holding the person rows (totals
 * and weekly series) of the repository's busiest people, so the cross-repository profile and the
 * proof card of the heaviest person read across four repositories, and the private one is there to
 * be left out. Cloned from the main run, so the numbers stay consistent with it.
 */
async function insertCompanionRepos(db: Tx, mainRunId: string): Promise<void> {
  const busiest = sql`person_id IN (
    SELECT person_id FROM run_person_stats WHERE run_id = ${mainRunId}::uuid AND NOT is_bot
    ORDER BY prs_merged DESC, person_id LIMIT ${COMPANION_PEOPLE})`;
  const columnsOf = async (table: string) => [
    ...(await db.execute<{ column_name: string }>(sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ${table} ORDER BY ordinal_position`)),
  ];
  const statsColumns = await columnsOf('run_person_stats');
  const weeklyColumns = await columnsOf('run_person_weekly');
  for (const companion of COMPANIONS) {
    await db.insert(repos).values(
      buildRepo({
        id: companion.id,
        nodeId: `R_${companion.id}`,
        owner: LARGE_OWNER,
        name: companion.name,
        description: 'A companion repository of the large dataset.',
        isPrivate: companion.isPrivate,
        ghCreatedAt: new Date('2018-01-01T00:00:00Z'),
      }),
    );
    await db.insert(repoNames).values(
      buildRepoName({
        repoId: companion.id,
        ownerLower: LARGE_OWNER,
        nameLower: companion.name,
        lastSeenAt: FINISHED_AT,
      }),
    );
    await db.insert(runs).values(
      buildRun({
        id: companion.runId,
        repoId: companion.id,
        requestedOwner: LARGE_OWNER,
        requestedName: companion.name,
        requestedKey: `${LARGE_OWNER}/${companion.name}`,
        status: 'ready',
        headSha: fakeSha(companion.id),
        githubSyncedAt: FINISHED_AT,
        ownershipMethod: 'full',
        ownershipCoverage: 1,
        createdAt: new Date(FINISHED_AT.getTime() - 3_600_000),
        startedAt: new Date(FINISHED_AT.getTime() - 3_000_000),
        finishedAt: FINISHED_AT,
      }),
    );
    const mine = sql`run_id = ${mainRunId}::uuid AND ${busiest}`;
    await cloneRunRows(db, 'run_person_stats', statsColumns, companion.runId, mine);
    await cloneRunRows(db, 'run_person_weekly', weeklyColumns, companion.runId, mine);
    await db.update(repos).set({ currentRunId: companion.runId }).where(eq(repos.id, companion.id));
  }
}

/**
 * Directories under every module (`src`, `src/lib`, `test`), their ownership rows (each person's
 * share of the module, split 0.7 / 0.25 / 0.3 between the directories, which add up to the module's
 * own lines: `src` holds `src/lib`) and the HEAD files that fill them.
 */
async function insertDirectoryTree(db: Tx, runId: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO run_areas (run_id, id, path, parent_id, depth, name, is_module, file_count,
      files_by_class, ownership_lines, surviving_attributed_lines, contributors, commits,
      lines_added_effective, lines_deleted_effective, first_activity_at, last_activity_at,
      top_owner_person_id, top_owner_share, top_owner_last_active_at, risk, ownership_coverage)
    SELECT m.run_id, ${DIR_AREA_BASE} + (m.id - 1) * 3 + d.i, m.path || '/' || d.sub,
           CASE WHEN d.i = 1 THEN ${DIR_AREA_BASE} + (m.id - 1) * 3 ELSE m.id END, d.depth, d.name,
           false, 10, '{}'::jsonb, round(m.module_ownership_lines * d.frac)::int,
           m.surviving_attributed_lines * d.frac, m.contributors, m.commits,
           m.lines_added_effective * d.frac, m.lines_deleted_effective * d.frac, m.first_activity_at,
           m.last_activity_at, m.top_owner_person_id, m.top_owner_share, m.top_owner_last_active_at,
           'none', 1
    FROM run_areas m
    CROSS JOIN (VALUES (0, 'src', 'src', 3, 0.7), (1, 'src/lib', 'lib', 4, 0.25),
                       (2, 'test', 'test', 3, 0.3)) d(i, sub, name, depth, frac)
    WHERE m.run_id = ${runId}::uuid AND m.is_module AND m.id > 0`);
  await db.execute(sql`
    INSERT INTO run_area_person_stats (run_id, area_id, person_id, surviving_lines, surviving_share,
      lines_added_effective, lines_deleted_effective, commits, prs_merged, first_at, last_at)
    SELECT s.run_id, ${DIR_AREA_BASE} + (s.area_id - 1) * 3 + d.i, s.person_id,
           s.surviving_lines * d.frac, least(1, s.surviving_lines * d.frac / a.ownership_lines),
           s.lines_added_effective * d.frac, s.lines_deleted_effective * d.frac, s.commits,
           s.prs_merged, s.first_at, s.last_at
    FROM run_area_person_stats s
    CROSS JOIN (VALUES (0, 0.7), (1, 0.25), (2, 0.3)) d(i, frac)
    JOIN run_areas a ON a.run_id = s.run_id AND a.id = ${DIR_AREA_BASE} + (s.area_id - 1) * 3 + d.i
    WHERE s.run_id = ${runId}::uuid AND s.area_id BETWEEN 1 AND ${MODULES}`);
  // Ten files in each directory (`lib` lines are part of `src`'s).
  await db.execute(sql`
    INSERT INTO run_files (run_id, path, blob_sha, file_class, line_count, byte_size, area_id,
      module_area_id)
    SELECT a.run_id, a.path || '/file-' || k || '.ts',
           lpad(to_hex(a.id * 100 + k), 40, '0'), (CASE WHEN a.name = 'test' THEN 'test' ELSE 'source' END)::file_class,
           (a.ownership_lines / 10), (a.ownership_lines / 10) * 32, a.id, (a.id - ${DIR_AREA_BASE}) / 3 + 1
    FROM run_areas a
    CROSS JOIN generate_series(1, 10) k
    WHERE a.run_id = ${runId}::uuid AND a.id >= ${DIR_AREA_BASE} AND a.name IN ('lib', 'test')`);
  await db.execute(sql`
    INSERT INTO run_files (run_id, path, blob_sha, file_class, line_count, byte_size, area_id,
      module_area_id)
    SELECT a.run_id, a.path || '/file-' || k || '.ts', lpad(to_hex(a.id * 100 + k), 40, '0'),
           'source', ((a.ownership_lines - lib.ownership_lines) / 10),
           ((a.ownership_lines - lib.ownership_lines) / 10) * 32, a.id, (a.id - ${DIR_AREA_BASE}) / 3 + 1
    FROM run_areas a
    JOIN run_areas lib ON lib.run_id = a.run_id AND lib.parent_id = a.id
    CROSS JOIN generate_series(1, 10) k
    WHERE a.run_id = ${runId}::uuid AND a.id >= ${DIR_AREA_BASE} AND a.name = 'src'`);
  await db.execute(sql`ANALYZE run_areas`);
  await db.execute(sql`ANALYZE run_files`);
  await db.execute(sql`ANALYZE run_area_person_stats`);
}

/**
 * About 20 changed files and one to three commits for every PR (`pr_files` rows are what the area
 * page's PR list joins), plus the heavy PR's 1,500 files and 40 commits. A PR's files sit in its
 * module (`1 + number % 40`, as `run_prs`): eight in `src/lib`, six in `src`, four in `test`, the
 * root lockfile and a generated bundle. Loaded with the table's indexes dropped, as the other big
 * tables are.
 */
async function insertPrFilesAndCommits(db: Tx, conn: Conn, prCount: number): Promise<void> {
  const heavyModule = 1 + (LARGE_HEAVY_PR % MODULES);
  function* fileRows() {
    for (let number = 1; number <= prCount; number += 1) {
      const module = `packages/module-${1 + (number % MODULES)}`;
      for (let k = 0; k < FILES_PER_PR; k += 1) {
        const path =
          k < 2
            ? `${module}/src/lib/file-${k}.ts`
            : k < 4
              ? `${module}/src/file-${k}.ts`
              : k < 5
                ? `${module}/test/file-${k}.ts`
                : number % 2 === 0
                  ? 'pnpm-lock.yaml'
                  : `${module}/dist/bundle-${number % 5}.js`;
        yield [LARGE_REPO_ID, number, path, 5 + ((number * (k + 1)) % 60), (number + k) % 20];
      }
    }
    for (let i = 1; i <= HEAVY_PR_FILES; i += 1) {
      yield [
        LARGE_REPO_ID,
        LARGE_HEAVY_PR,
        `packages/module-${heavyModule}/src/bulk/part-${i}.ts`,
        10 + (i % 90),
        i % 13,
      ];
    }
  }
  await loadWithoutIndexes(db, 'pr_files', () =>
    copyRows(
      conn,
      'pr_files',
      ['repo_id', 'pr_number', 'path', 'additions', 'deletions'],
      fileRows(),
    ),
  );
  await db.execute(sql`
    INSERT INTO pr_commits (repo_id, pr_number, sha, author_user_ids, message_headline)
    SELECT ${LARGE_REPO_ID}, g, lpad(to_hex(g * 100 + c), 40, '0'), ARRAY[]::bigint[],
           CASE WHEN c = 0 THEN 'feat: change number ' || g ELSE 'address review comments (' || c || ')' END
    FROM generate_series(1, ${prCount}::int) g
    CROSS JOIN generate_series(0, 2) c
    WHERE c <= g % 3`);
  await db.execute(sql`
    INSERT INTO pr_commits (repo_id, pr_number, sha, author_user_ids, message_headline)
    SELECT ${LARGE_REPO_ID}, ${LARGE_HEAVY_PR}, lpad(to_hex(900000 + c), 40, '0'), ARRAY[]::bigint[],
           'wip: heavy change part ' || c
    FROM generate_series(1, ${HEAVY_PR_COMMITS}) c`);
  await db.execute(sql`ANALYZE pr_files`);
  await db.execute(sql`ANALYZE pr_commits`);
}

/**
 * Ownership rows of the `packages` container: every module lives in it, so each person holds there
 * what they hold in the repository (the root's rows), over `packages`' own lines.
 */
async function insertPackagesStats(db: Tx, runId: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO run_area_person_stats (run_id, area_id, person_id, surviving_lines, surviving_share,
      lines_added_effective, lines_deleted_effective, commits, prs_merged, first_at, last_at)
    SELECT s.run_id, ${LARGE_PACKAGES_AREA_ID}::int, s.person_id, s.surviving_lines,
           least(1, s.surviving_lines / a.ownership_lines), s.lines_added_effective,
           s.lines_deleted_effective, s.commits, s.prs_merged, s.first_at, s.last_at
    FROM run_area_person_stats s
    JOIN run_areas a ON a.run_id = s.run_id AND a.id = ${LARGE_PACKAGES_AREA_ID}::int
    WHERE s.run_id = ${runId}::uuid AND s.area_id = 0 AND s.surviving_lines > 0`);
}
