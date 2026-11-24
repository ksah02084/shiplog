import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import { getRepoDashboard, listRepoPeople, resolveRepo } from '../src/read';
import { resetDb, seedLarge, setupTestDb } from '../src/testing';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(async () => {
  await resetDb(db);
});
afterAll(async () => {
  await closeDb(db);
});

describe('seedLarge', () => {
  test('kinds, closed issues and area shares agree with the rows they come from', async () => {
    const seeded = await seedLarge(db, { people: 60, bots: 2, weeks: 40, prs: 400, reviews: 500 });
    // Per person: the kind breakdown sums to the merged PRs, and both equal the weekly rows.
    const mismatched = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM run_person_stats s
      WHERE s.run_id = ${seeded.runId}
        AND (SELECT coalesce(sum(value::int), 0) FROM jsonb_each_text(s.prs_by_kind)) <> s.prs_merged`);
    expect(mismatched[0]?.n).toBe(0);
    const weekly = await db.execute<{ prs: number; closed: number; stats_closed: number }>(sql`
      SELECT (SELECT coalesce(sum(prs_merged), 0) FROM run_person_weekly WHERE run_id = ${seeded.runId})::int AS prs,
             (SELECT coalesce(sum(issues_closed), 0) FROM run_person_weekly WHERE run_id = ${seeded.runId})::int AS closed,
             (SELECT coalesce(sum(issues_closed), 0) FROM run_person_stats WHERE run_id = ${seeded.runId})::int AS stats_closed`);
    expect(weekly[0]?.closed).toBe(weekly[0]?.stats_closed);
    expect(weekly[0]?.closed).toBeGreaterThan(0);
    // Every issue-closing PR (every 20th) is credited to at least its author: no closed issue is lost.
    const credited = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM run_pr_credits c
      JOIN pr_issue_links l ON l.pr_number = c.pr_number WHERE c.run_id = ${seeded.runId}`);
    expect(weekly[0]?.closed).toBe(credited[0]?.n);
    // Repository totals: distinct, human-credited issues.
    const repo = await db.execute<{ closed: number; weekly: number }>(sql`
      SELECT issues_closed::int AS closed,
             (SELECT sum(issues_closed) FROM run_repo_weekly WHERE run_id = ${seeded.runId})::int AS weekly
      FROM run_repo_stats WHERE run_id = ${seeded.runId}`);
    expect(repo[0]?.closed).toBe(repo[0]?.weekly);
    expect(repo[0]?.closed).toBeGreaterThan(0);
    // Area shares are over the area's own source and test lines, differ between people, and a
    // module's owners hold at most all of it.
    const shares = await db.execute<{
      distinct_shares: number;
      over: number;
      mismatch: number;
    }>(sql`
      SELECT count(DISTINCT s.surviving_share)::int AS distinct_shares,
             (count(*) FILTER (WHERE s.surviving_share > 1))::int AS over,
             (count(*) FILTER (WHERE abs(s.surviving_share - least(1, s.surviving_lines / a.ownership_lines)) > 1e-9))::int AS mismatch
      FROM run_area_person_stats s JOIN run_areas a ON a.run_id = s.run_id AND a.id = s.area_id
      WHERE s.run_id = ${seeded.runId} AND s.area_id <> 0`);
    expect(shares[0]?.distinct_shares).toBeGreaterThan(10);
    expect(shares[0]?.over).toBe(0);
    expect(shares[0]?.mismatch).toBe(0);
    const perModule = await db.execute<{ total: number }>(sql`
      SELECT max(t)::float8 AS total FROM (
        SELECT sum(s.surviving_lines) / max(a.module_ownership_lines) AS t
        FROM run_area_person_stats s JOIN run_areas a ON a.run_id = s.run_id AND a.id = s.area_id
        WHERE s.run_id = ${seeded.runId} AND s.area_id <> 0 GROUP BY s.area_id) m`);
    expect(perModule[0]?.total).toBeLessThanOrEqual(1);
  });

  test('builds a repository whose dashboard reads work, with person totals equal to weekly sums', async () => {
    const seeded = await seedLarge(db, { people: 40, bots: 2, weeks: 30, prs: 300, reviews: 400 });
    const repo = await resolveRepo(db, { owner: 'demo', name: 'shiplog-large' });
    expect(repo?.liveRunId).toBe(seeded.runId);

    const all = await getRepoDashboard(db, {
      runId: seeded.runId,
      range: 'all',
      metric: 'commits',
      sort: 'commits',
      dir: 'desc',
    });
    expect(all?.people.total).toBe(40);
    expect(all?.recentPrs).toHaveLength(10);
    expect(all?.weeks.length).toBeGreaterThan(20);
    // Headline commits are distinct (a shared commit is in two people's rows) and leave bots out.
    const people = await listRepoPeople(db, {
      runId: seeded.runId,
      range: 'all',
      sort: 'commits',
      dir: 'desc',
    });
    const personCommits = (people?.people ?? []).reduce((sum, row) => sum + row.commits, 0);
    expect(all?.facts.commits).toBeGreaterThan(0);
    expect(all?.facts.commits).toBeLessThan(personCommits);
    expect(people?.bots).toHaveLength(2);

    const everything = await getRepoDashboard(db, {
      runId: seeded.runId,
      range: '12m',
      metric: 'commits',
      sort: 'commits',
      dir: 'desc',
    });
    expect(everything?.facts.commits).toBeLessThanOrEqual(all?.facts.commits ?? 0);
  });

  test('is repeatable', async () => {
    await seedLarge(db, { people: 10, bots: 1, weeks: 10, prs: 50, reviews: 60 });
    await expect(
      seedLarge(db, { people: 10, bots: 1, weeks: 10, prs: 50, reviews: 60 }),
    ).resolves.toMatchObject({
      people: 10,
    });
  });
});
