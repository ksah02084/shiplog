import type { Db } from '@shiplog/db';
import { sql } from 'drizzle-orm';

// Synthetic large-repository generator for the aggregation benchmark. Everything is produced by
// INSERT ... SELECT inside Postgres, so a 300k-commit history takes minutes, not hours. The data is
// deterministic. Shapes are modest per commit (about 5 files), like the planning sizes in
// DATA_MODEL §10: 300k commits, 2k people, 1.5M file changes, 20k PRs, 400k PR files. Work has
// locality like a real project: a person works in two modules, and a commit or PR stays in one.

export interface SyntheticOptions {
  commits: number;
  people: number;
  /** Every 15th commit lands a PR, so PRs = commits / 15 (capped by this number). */
  prs: number;
}

export interface SyntheticRepo {
  repoId: number;
  runId: string;
  headSha: string;
  /** `git ls-tree -r -z --long` output of the HEAD tree. */
  lsTree: Buffer;
  headFileCount: number;
}

const MODULES = 40;
const PACKAGES = 7;
const FILES_PER_PACKAGE = 500;
const LIVE_FILES_PER_PACKAGE = 400;
const FILES_PER_COMMIT = 5;
const BASE_TIME = '2016-01-04T00:00:00Z';

const APP_MODULES = 25;

/**
 * Path of file `k` of package `p` of module `m` (SQL expressions or JS numbers rendered as SQL):
 * a monorepo layout `apps/app<m>` / `packages/pkg<m>` with 4 to 6 directory levels, e.g.
 * `apps/app3/src/feat2/comp4/sub1/f17.ts`.
 */
const pathSql = (m: string, p: string, k: string) =>
  sql.raw(
    `(case when (${m}) < ${APP_MODULES} then 'apps/app' || (${m}) else 'packages/pkg' || (${m}) end` +
      ` || '/src/feat' || (${p})` +
      ` || (case (${k}) % 3 when 0 then '' when 1 then '/comp' || ((${k}) % 5)` +
      ` else '/comp' || ((${k}) % 5) || '/sub' || ((${k}) % 2) end)` +
      ` || '/f' || (${k}) || '.ts')`,
  );

/** The same path as `pathSql`, in JS, for the HEAD tree. */
function filePath(m: number, p: number, k: number): string {
  const root = m < APP_MODULES ? `apps/app${m}` : `packages/pkg${m}`;
  const inner = k % 3 === 0 ? '' : k % 3 === 1 ? `/comp${k % 5}` : `/comp${k % 5}/sub${k % 2}`;
  return `${root}/src/feat${p}${inner}/f${k}.ts`;
}

const blobSha = (index: number): string => index.toString(16).padStart(40, '0');
const MANIFEST_BASE = MODULES * PACKAGES * FILES_PER_PACKAGE;

const lsLine = (index: number, path: string): string =>
  `100644 blob ${blobSha(index)} ${'120'.padStart(7)}\t${path}\0`;

/**
 * HEAD tree: files `k < 400` of every package exist (the rest were deleted over time), plus one
 * `package.json` per module so that the manifest rule finds 40 modules.
 */
function buildLsTree(): { buffer: Buffer; count: number } {
  const lines: string[] = [];
  for (let m = 0; m < MODULES; m += 1) {
    const root = m < APP_MODULES ? `apps/app${m}` : `packages/pkg${m}`;
    lines.push(lsLine(MANIFEST_BASE + m, `${root}/package.json`));
    for (let p = 0; p < PACKAGES; p += 1) {
      for (let k = 0; k < LIVE_FILES_PER_PACKAGE; k += 1) {
        lines.push(lsLine((m * PACKAGES + p) * FILES_PER_PACKAGE + k, filePath(m, p, k)));
      }
    }
  }
  return { buffer: Buffer.from(lines.join(''), 'latin1'), count: lines.length };
}

/** The repository of an earlier `generateSyntheticRepo` call, for repeated runs on the same data. */
export async function findSyntheticRepo(db: Db): Promise<SyntheticRepo | null> {
  const [row] = await db.execute<{ id: string; head_sha: string }>(
    sql`select id, head_sha from runs where requested_key = 'bench/synthetic' limit 1`,
  );
  if (!row) return null;
  const tree = buildLsTree();
  return {
    repoId: 900_001,
    runId: row.id,
    headSha: row.head_sha,
    lsTree: tree.buffer,
    headFileCount: tree.count,
  };
}

export async function generateSyntheticRepo(
  db: Db,
  options: SyntheticOptions,
): Promise<SyntheticRepo> {
  const { commits, people } = options;
  const prs = Math.min(options.prs, Math.floor(commits / 15));
  const repoId = 900_001;
  const exec = (query: ReturnType<typeof sql>) => db.execute(query);

  await exec(sql`insert into repos (id, node_id, owner, name, default_branch, is_private, is_fork,
    is_archived, size_kb, gh_created_at, created_at, updated_at)
    values (${repoId}, 'R_bench', 'bench', 'synthetic', 'main', false, false, false, 1, now(), now(), now())`);
  const [run] = await exec(sql`insert into runs (repo_id, requested_owner, requested_name,
    requested_key, kind, status, github_synced_at, head_sha)
    values (${repoId}, 'bench', 'synthetic', 'bench/synthetic', 'full', 'running', now(),
      ${blobSha(commits)})
    returning id`);
  const runId = (run as { id: string }).id;

  await exec(sql`insert into people (kind, github_user_id, login, display_name)
    select 'user', 1000000 + i, 'u' || i, 'User ' || i from generate_series(1, ${people}) i`);
  await exec(sql`insert into person_aliases (repo_id, email_hmac, person_id, group_key, source,
      display_name, commit_count, sample_commit_sha, first_seen_at, last_seen_at)
    select ${repoId}, 'e' || p.github_user_id - 1000000, p.id, 'g' || p.id, 'api', p.display_name,
      1, ${blobSha(1)}, ${BASE_TIME}::timestamptz, ${BASE_TIME}::timestamptz
    from people p`);

  await exec(sql`insert into commits (repo_id, sha, author_email_hmac, author_name,
      committer_email_hmac, authored_at, committed_at, subject, is_first_parent, files_changed,
      additions_raw, deletions_raw, is_sweep, pr_number, ingested_run_id)
    select ${repoId}, lpad(to_hex(i), 40, '0'), 'e' || (1 + (i::bigint * 7919) % ${people}), 'n',
      'c', ${BASE_TIME}::timestamptz + i * interval '17 minutes',
      ${BASE_TIME}::timestamptz + i * interval '17 minutes',
      'feat: change ' || i || case when i % 15 = 0 then ' (#' || (i / 15) || ')' else '' end,
      true, ${FILES_PER_COMMIT}, 100, 20, i % 5000 = 0,
      case when i % 15 = 0 and i / 15 <= ${prs} then i / 15 else null end, ${runId}::uuid
    from generate_series(1, ${commits}) i`);
  await exec(sql`insert into commit_authors (repo_id, sha, email_hmac, role, name)
    select ${repoId}, lpad(to_hex(i), 40, '0'), 'e' || (1 + (i::bigint * 7919) % ${people}),
      'author', 'n' from generate_series(1, ${commits}) i`);
  await exec(sql`insert into commit_authors (repo_id, sha, email_hmac, role, name)
    select ${repoId}, lpad(to_hex(i), 40, '0'), 'e' || (1 + (i::bigint * 104729) % ${people}),
      'coauthor', 'n'
    from generate_series(1, ${commits}) i
    where i % 10 = 0 and (i::bigint * 104729) % ${people} <> (i::bigint * 7919) % ${people}`);

  await exec(sql`insert into file_changes (repo_id, sha, path, old_path, additions, deletions,
      file_class, is_outlier, classifier_version)
    select ${repoId}, lpad(to_hex(i), 40, '0'),
      ${pathSql(`((i::bigint * 7919) % ${people} + i % 2) % ${MODULES}`, '(i * 3 + j) % 7', `(i::bigint * j + j) % ${FILES_PER_PACKAGE}`)},
      case when j = 1 and i % 50 = 0
        then ${pathSql(`((i::bigint * 7919) % ${people} + i % 2) % ${MODULES}`, '(i * 3 + j + 1) % 7', `(i::bigint * j + j) % ${FILES_PER_PACKAGE}`)}
        else null end,
      1 + (i * j) % 40, (i + j) % 15,
      case when ((i::bigint * j + j) % ${FILES_PER_PACKAGE}) % 10 = 0 then 'docs'::file_class
           when ((i::bigint * j + j) % ${FILES_PER_PACKAGE}) % 20 = 1 then 'generated'::file_class
           else 'source'::file_class end,
      false, 1
    from generate_series(1, ${commits}) i cross join generate_series(1, ${FILES_PER_COMMIT}) j`);

  await exec(sql`insert into pull_requests (repo_id, number, gh_id, node_id, title, state,
      author_person_id, created_at, updated_at_gh, merged_at, merge_commit_sha, base_ref, additions,
      deletions, changed_files, labels)
    select ${repoId}, n, 1000000 + n, 'PR_' || n,
      case n % 4 when 0 then 'feat: add ' || n when 1 then 'fix(api): repair ' || n
        else 'Update ' || n end,
      'merged', (select min(id) from people) + (n::bigint * 31) % ${people},
      ${BASE_TIME}::timestamptz + (n * 15 * 17) * interval '1 minute' - interval '3 hours',
      ${BASE_TIME}::timestamptz + (n * 15 * 17) * interval '1 minute',
      ${BASE_TIME}::timestamptz + (n * 15 * 17) * interval '1 minute',
      lpad(to_hex(n * 15), 40, '0'), 'main', 10, 2, 5,
      case when n % 3 = 0 then array['enhancement'] else array[]::text[] end
    from generate_series(1, ${prs}) n`);
  await exec(sql`insert into pr_files (repo_id, pr_number, path, additions, deletions)
    select ${repoId}, n,
      ${pathSql(`((n::bigint * 31) % ${people} + n % 2) % ${MODULES}`, '(n * 3 + j) % 7', `(n::bigint * 7 + j * 13) % ${FILES_PER_PACKAGE}`)},
      1 + (n * j) % 30, j % 5
    from generate_series(1, ${prs}) n cross join generate_series(1, 20) j`);
  await exec(sql`insert into pr_commits (repo_id, pr_number, sha, author_user_ids)
    select ${repoId}, n, lpad(to_hex(n * 15 - j), 40, '0'),
      array[1000000 + 1 + ((n * 15 - j)::bigint * 7919) % ${people}]
    from generate_series(1, ${prs}) n cross join generate_series(1, 3) j`);
  await exec(sql`insert into pr_reviews (gh_id, repo_id, pr_number, reviewer_person_id, state,
      submitted_at, inline_comment_count, body_length, is_substantive)
    select n * 10 + j, ${repoId}, n,
      (select min(id) from people) + ((n::bigint * 17 + j * 101) % ${people}),
      case j % 3 when 0 then 'approved' when 1 then 'commented' else 'changes_requested' end::review_state,
      ${BASE_TIME}::timestamptz + (n * 15 * 17) * interval '1 minute' - interval '1 hour',
      j % 4, 30, j % 3 <> 0
    from generate_series(1, ${prs}) n cross join generate_series(1, 5) j`);

  const tree = buildLsTree();
  const files = tree.count;
  await exec(sql`insert into blob_stats (repo_id, blob_sha, line_count, byte_size, is_binary,
      has_generated_marker)
    select ${repoId}, lpad(to_hex(idx), 40, '0'), 120, 3000, false, false
    from (
      select (m * ${PACKAGES} + p) * ${FILES_PER_PACKAGE} + k as idx
      from generate_series(0, ${MODULES - 1}) m cross join generate_series(0, ${PACKAGES - 1}) p
      cross join generate_series(0, ${LIVE_FILES_PER_PACKAGE - 1}) k
      union all select ${MANIFEST_BASE} + m from generate_series(0, ${MODULES - 1}) m) x`);
  await exec(sql`analyze`);
  return { repoId, runId, headSha: blobSha(commits), lsTree: tree.buffer, headFileCount: files };
}
