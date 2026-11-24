import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  getProfile,
  getProofCard,
  listRecentRepos,
  PROOF_CARD_AREAS,
  PROOF_CARD_THEMES,
  type ProfileUser,
  resolveProfileUser,
  searchCommandMenu,
} from '../src/read';
import { resolveRange } from '../src/read/range';
import { people, repos, runPersonNarratives, runPersonStats, runs } from '../src/schema';
import {
  buildPerson,
  buildRun,
  buildRunPersonNarrative,
  buildRunPersonStats,
  DEMO_CURRENT_RUN_ID,
  DEMO_DOCS_RUN_ID,
  DEMO_PRIVATE_REPO_ID,
  DEMO_PRIVATE_RUN_ID,
  DEMO_REPO_ID,
  resetDb,
  seedDemo,
  setupTestDb,
} from '../src/testing';
import { markRepoHidden } from '../src/write';

// The cross-repository profile and the proof card (Task 15, UI 4.8 and 4.9) on the demo dataset:
// Ada works in the main repository, the public docs repository and the private notes repository.

let db: Db;
let ids: number[];

const ADA = 0;
const GRACE = 1;
const LINUS = 2;
const BARBARA = 5;
const BOT = 10;
const UNLINKED = 11;

// Seeded once (it takes seconds); the tests that change rows put them back.
beforeAll(async () => {
  db = await setupTestDb();
  await resetDb(db);
  ({ personIds: ids } = await seedDemo(db));
}, 60_000);
afterAll(async () => {
  await resetDb(db);
  await closeDb(db);
});

const idOf = (member: number) => {
  const id = ids[member];
  if (id === undefined) throw new Error(`no person ${member}`);
  return id;
};

async function userOf(slug: string): Promise<ProfileUser> {
  const user = await resolveProfileUser(db, slug);
  if (!user) throw new Error(`no profile user ${slug}`);
  return user;
}

const profileOf = async (slug: string, range = 'all') =>
  getProfile(db, { person: await userOf(slug), range });

const card = (runId: string, member: number, withNarrative = true) =>
  getProofCard(db, { runId, personId: idOf(member), withNarrative });

describe('resolveProfileUser', () => {
  test('finds a linked user by login in any casing, and by ~id, with the canonical identity', async () => {
    expect((await userOf('ada-l')).identity).toBe('ada-l');
    expect((await userOf('ADA-L')).identity).toBe('ada-l');
    expect((await userOf(`~${idOf(ADA)}`)).identity).toBe('ada-l');
    expect(await userOf('ada-l')).toMatchObject({
      personId: idOf(ADA),
      displayName: 'Ada Lovelace',
      kind: 'user',
      isBot: false,
    });
  });

  test('bots, unlinked identities and unknown or malformed slugs are not users', async () => {
    expect(await resolveProfileUser(db, 'dependabot[bot]')).toBeNull();
    expect(await resolveProfileUser(db, `~${idOf(BOT)}`)).toBeNull();
    expect(await resolveProfileUser(db, `~${idOf(UNLINKED)}`)).toBeNull();
    expect(await resolveProfileUser(db, 'nobody-here')).toBeNull();
    expect(await resolveProfileUser(db, '~0')).toBeNull();
    expect(await resolveProfileUser(db, '../etc')).toBeNull();
    expect(await resolveProfileUser(db, '')).toBeNull();
  });

  test('a user with no live run anywhere is not found', async () => {
    const [row] = await db
      .insert(people)
      .values(buildPerson({ kind: 'user', login: 'no-activity', githubUserId: 940_001 }))
      .returning({ id: people.id });
    try {
      expect(row).toBeDefined();
      expect(await resolveProfileUser(db, 'no-activity')).toBeNull();
    } finally {
      await db.delete(people).where(eq(people.githubUserId, 940_001));
    }
  });
});

describe('getProfile', () => {
  test('lists the public repositories with activity, never the private one, most recent first', async () => {
    const profile = await profileOf('ada-l');
    expect(profile?.repos.map((repo) => `${repo.owner}/${repo.name}`)).toEqual([
      'demo/shiplog-demo',
      'demo/shiplog-docs',
    ]);
    expect(JSON.stringify(profile)).not.toContain('internal-notes');
    expect(profile?.truncated).toBe(false);
  });

  test('totals add only the additive counts, over the repositories listed', async () => {
    const profile = await profileOf('ada-l');
    if (!profile) throw new Error('no profile');
    expect(Object.keys(profile.totals).sort()).toEqual([
      'issuesClosed',
      'prsMerged',
      'repositories',
      'reviewsSubstantive',
    ]);
    expect(profile.totals.repositories).toBe(2);
    expect(profile.totals.prsMerged).toBe(sumOf(profile.repos.map((repo) => repo.prsMerged)));
    expect(profile.totals.reviewsSubstantive).toBe(
      sumOf(profile.repos.map((repo) => repo.reviewsSubstantive)),
    );
    expect(profile.totals.issuesClosed).toBe(sumOf(profile.repos.map((repo) => repo.issuesClosed)));
    // The share of current code is per repository and is not summed anywhere.
    for (const repo of profile.repos) {
      expect(repo.survivingShare).toBeGreaterThan(0);
      expect(repo.survivingShare).toBeLessThanOrEqual(1);
    }
  });

  test('a repository made public joins the list and the totals; a private one leaves', async () => {
    try {
      await db.update(repos).set({ isPrivate: false }).where(eq(repos.id, DEMO_PRIVATE_REPO_ID));
      const open = await profileOf('ada-l');
      expect(open?.repos.map((repo) => repo.name)).toContain('internal-notes');
      expect(open?.totals.repositories).toBe(3);
      await db.update(repos).set({ isPrivate: true }).where(eq(repos.id, DEMO_REPO_ID));
      const closed = await profileOf('ada-l');
      expect(closed?.repos.map((repo) => repo.name)).toEqual(['shiplog-docs', 'internal-notes']);
    } finally {
      await db.update(repos).set({ isPrivate: true }).where(eq(repos.id, DEMO_PRIVATE_REPO_ID));
      await db.update(repos).set({ isPrivate: false }).where(eq(repos.id, DEMO_REPO_ID));
    }
  });

  test('a user whose only repositories are private has no profile', async () => {
    // Linus works in the main repository and the private one; with the main one private too, nothing is public.
    const linus = await userOf('linus-t');
    await db.update(repos).set({ isPrivate: true }).where(eq(repos.id, DEMO_REPO_ID));
    try {
      expect(await getProfile(db, { person: linus, range: 'all' })).toBeNull();
    } finally {
      await db.update(repos).set({ isPrivate: false }).where(eq(repos.id, DEMO_REPO_ID));
    }
  });

  test('the period spans the public repositories only', async () => {
    const profile = await profileOf('ada-l');
    const private_ = await db.execute<{ first: Date }>(sql`
      SELECT first_contribution_at AS first FROM run_person_stats
      WHERE run_id = ${DEMO_PRIVATE_RUN_ID} AND person_id = ${idOf(ADA)}`);
    expect(private_).toHaveLength(1);
    const all = await db.execute<{ first: Date; last: Date }>(sql`
      SELECT min(first_contribution_at) AS first, max(last_contribution_at) AS last
      FROM run_person_stats WHERE person_id = ${idOf(ADA)} AND run_id IN (${DEMO_CURRENT_RUN_ID}, ${DEMO_DOCS_RUN_ID})`);
    expect(profile?.period.first.getTime()).toBe(new Date(all[0]?.first ?? 0).getTime());
    expect(profile?.period.last.getTime()).toBe(new Date(all[0]?.last ?? 0).getTime());
  });

  test('a range sums the weekly rows of that range in each repository, anchored to its own run', async () => {
    const all = await profileOf('ada-l');
    const ranged = await profileOf('ada-l', '90d');
    if (!all || !ranged) throw new Error('no profile');
    for (const repo of ranged.repos) {
      const run = await db.execute<{ id: string; finished: Date }>(sql`
        SELECT r.id::text AS id, r.finished_at AS finished FROM runs r
        JOIN repos p ON p.current_run_id = r.id WHERE p.name = ${repo.name}`);
      const weeks = resolveRange('90d', new Date(run[0]?.finished ?? 0));
      const expected = await db.execute<{ prs: number; reviews: number }>(sql`
        SELECT coalesce(sum(prs_merged), 0)::int AS prs, coalesce(sum(reviews_substantive), 0)::int AS reviews
        FROM run_person_weekly
        WHERE run_id = ${run[0]?.id} AND person_id = ${idOf(ADA)}
          AND week BETWEEN ${weeks?.fromWeek} AND ${weeks?.toWeek}`);
      expect(repo.prsMerged).toBe(expected[0]?.prs);
      expect(repo.reviewsSubstantive).toBe(expected[0]?.reviews);
    }
    expect(ranged.totals.prsMerged).toBeLessThan(all.totals.prsMerged);
    // The period and the share of code are all time and HEAD: a range does not touch them.
    expect(ranged.period).toEqual(all.period);
    const share = (profile: typeof all, name: string) =>
      profile.repos.find((repo) => repo.name === name)?.survivingShare;
    expect(share(ranged, 'shiplog-demo')).toBe(share(all, 'shiplog-demo'));
  });

  test('a range with no activity lists nothing and sums to zero', async () => {
    const profile = await profileOf('ada-l', '2020-01..2020-02');
    expect(profile?.repos).toEqual([]);
    expect(profile?.totals).toEqual({
      repositories: 0,
      prsMerged: 0,
      reviewsSubstantive: 0,
      issuesClosed: 0,
    });
  });

  test('reads the live run of each repository, not a newer one that is not live', async () => {
    const before = await profileOf('ada-l');
    const newer = '01900000-0000-7000-8000-0000000000aa';
    await db.insert(runs).values(
      buildRun({
        id: newer,
        repoId: DEMO_REPO_ID,
        requestedOwner: 'demo',
        requestedName: 'shiplog-demo',
        requestedKey: 'demo/shiplog-demo',
        status: 'ready',
        finishedAt: new Date('2026-04-01T00:00:00Z'),
      }),
    );
    await db
      .insert(runPersonStats)
      .values(buildRunPersonStats({ runId: newer, personId: idOf(ADA), prsMerged: 9999 }));
    try {
      expect(await profileOf('ada-l')).toEqual(before);
    } finally {
      await db.delete(runs).where(eq(runs.id, newer));
    }
  });
});

describe('a repository that was public and is hidden by the worker', () => {
  test('leaves the profile, its totals, the recent list and global search at once, and keeps its data', async () => {
    const before = await profileOf('grace-h');
    expect(before?.repos.map((repo) => repo.name)).toContain('shiplog-docs');
    const hidden = await markRepoHidden(db, { owner: 'DEMO', name: 'Shiplog-Docs' }, new Date());
    expect(hidden).toBe(1);
    try {
      const after = await profileOf('grace-h');
      expect(after?.repos.map((repo) => repo.name)).toEqual(['shiplog-demo']);
      expect(after?.totals.repositories).toBe(1);
      expect(after?.totals.prsMerged).toBeLessThan(before?.totals.prsMerged ?? 0);
      expect((await listRecentRepos(db, 10)).map((repo) => repo.name)).toEqual(['shiplog-demo']);
      const found = await searchCommandMenu(db, { scope: null, q: 'shiplog-docs' });
      expect(found?.scope === 'global' && found.repos).toEqual([]);
      expect(await markRepoHidden(db, { owner: 'demo', name: 'shiplog-docs' }, new Date())).toBe(0);
      // The data is still there for an operator, and the card still resolves for the owner.
      expect((await card(DEMO_DOCS_RUN_ID, GRACE))?.facts.prsMerged).toBeGreaterThan(0);
    } finally {
      await db.update(repos).set({ isPrivate: false }).where(eq(repos.name, 'shiplog-docs'));
    }
    expect((await profileOf('grace-h'))?.repos.map((repo) => repo.name)).toContain('shiplog-docs');
  });

  test('marking by id hides a repository too, and is a no-op for an unknown one', async () => {
    expect(await markRepoHidden(db, { repoId: 1 }, new Date())).toBe(0);
    expect(await markRepoHidden(db, { owner: 'nobody', name: 'nothing' }, new Date())).toBe(0);
    expect(await markRepoHidden(db, { repoId: DEMO_PRIVATE_REPO_ID }, new Date())).toBe(0);
  });
});

describe('getProofCard', () => {
  test('carries the facts of UI 4.9 from the person row of the run', async () => {
    const result = await card(DEMO_CURRENT_RUN_ID, ADA);
    if (!result) throw new Error('no card');
    const [stats] = await db
      .select()
      .from(runPersonStats)
      .where(
        and(eq(runPersonStats.runId, DEMO_CURRENT_RUN_ID), eq(runPersonStats.personId, idOf(ADA))),
      );
    expect(result.person.identity).toBe('ada-l');
    expect(result.facts).toMatchObject({
      prsMerged: stats?.prsMerged,
      reviewsSubstantive: stats?.reviewsSubstantive,
      issuesClosed: stats?.issuesClosed,
      survivingShare: stats?.survivingShare,
      activeWeeks: stats?.activeWeeks,
    });
    expect(result.period).toEqual({
      first: stats?.firstContributionAt,
      last: stats?.lastContributionAt,
    });
    expect(sumOf(result.facts.prsByKind.map((entry) => entry.count))).toBe(result.facts.prsMerged);
    const counts = result.facts.prsByKind.map((entry) => entry.count);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(result.run.id).toBe(DEMO_CURRENT_RUN_ID);
  });

  test('names at most three areas, the one with the most surviving lines first', async () => {
    const result = await card(DEMO_CURRENT_RUN_ID, ADA);
    const areas = result?.topAreas ?? [];
    expect(areas.length).toBeGreaterThan(0);
    expect(areas.length).toBeLessThanOrEqual(PROOF_CARD_AREAS);
    const lines = areas.map((area) => area.survivingLines);
    expect(lines).toEqual([...lines].sort((a, b) => b - a));
  });

  test('works with a narrative (headline and up to three themes with citations) and without', async () => {
    const withNarrative = await card(DEMO_CURRENT_RUN_ID, ADA);
    expect(withNarrative?.narrative?.headline?.text).toContain('Ada Lovelace');
    expect(withNarrative?.narrative?.themes.length).toBeLessThanOrEqual(PROOF_CARD_THEMES);
    expect(withNarrative?.narrative?.notable).toEqual([]);
    for (const theme of withNarrative?.narrative?.themes ?? []) {
      expect(theme.prs.length).toBeGreaterThan(0);
    }
    // No narrative row in the docs repository for Ada, and none when asked not to read it.
    expect((await card(DEMO_DOCS_RUN_ID, ADA))?.narrative).toBeNull();
    expect((await card(DEMO_CURRENT_RUN_ID, ADA, false))?.narrative).toBeNull();
    expect((await card(DEMO_DOCS_RUN_ID, GRACE))?.narrative).not.toBeNull();
  });

  test('shows only the current prompt version, and only claims citing the person own merged PRs', async () => {
    const where = and(
      eq(runPersonNarratives.runId, DEMO_CURRENT_RUN_ID),
      eq(runPersonNarratives.personId, idOf(ADA)),
    );
    const [row] = await db.select().from(runPersonNarratives).where(where);
    if (!row) throw new Error('no narrative');
    await db.update(runPersonNarratives).set({ promptVersion: 'person-narrative@0' }).where(where);
    expect((await card(DEMO_CURRENT_RUN_ID, ADA))?.narrative).toBeNull();

    await db
      .update(runPersonNarratives)
      .set({
        promptVersion: row.promptVersion,
        narrative: {
          headline: { text: 'Cites a stranger', prs: [987_654] },
          themes: [
            { title: 'Mixed', description: 'One real and one foreign PR', prs: [987_654, 1] },
            { title: 'Supported', description: 'Cites a credited PR only', prs: [1] },
            { title: 'Foreign only', description: 'Nothing credited', prs: [987_654] },
          ],
          notable: [],
        },
      })
      .where(where);
    const mixed = await card(DEMO_CURRENT_RUN_ID, ADA);
    expect(mixed?.narrative?.headline).toBeNull();
    // A claim with any citation outside the person's credited PRs is dropped whole.
    expect(mixed?.narrative?.themes.map((theme) => theme.title)).toEqual(['Supported']);
    expect(mixed?.narrative?.themes[0]?.prs).toEqual([1]);

    await db
      .update(runPersonNarratives)
      .set({
        narrative: { headline: { text: 'x', prs: [987_654] }, themes: [], notable: [] },
      })
      .where(where);
    expect((await card(DEMO_CURRENT_RUN_ID, ADA))?.narrative).toBeNull();
    await db
      .update(runPersonNarratives)
      .set({ promptVersion: row.promptVersion, narrative: row.narrative })
      .where(where);
    expect((await card(DEMO_CURRENT_RUN_ID, ADA))?.narrative).not.toBeNull();
  });

  test('is absent for bots, unlinked identities, people not in the run, and unknown runs', async () => {
    expect(await card(DEMO_CURRENT_RUN_ID, BOT)).toBeNull();
    expect(await card(DEMO_CURRENT_RUN_ID, UNLINKED)).toBeNull();
    // Barbara is in the docs repository but not in the private one.
    expect(await card(DEMO_PRIVATE_RUN_ID, BARBARA)).toBeNull();
    expect(await card(DEMO_PRIVATE_RUN_ID, LINUS)).not.toBeNull();
    expect(await card('01900000-0000-7000-8000-0000000000ee', ADA)).toBeNull();
  });

  test('a narrative row from a malformed body is treated as none', async () => {
    await db.insert(runPersonNarratives).values(
      buildRunPersonNarrative({
        runId: DEMO_DOCS_RUN_ID,
        personId: idOf(BARBARA),
        narrative: { headline: 42, themes: 'x' },
      }),
    );
    try {
      expect((await card(DEMO_DOCS_RUN_ID, BARBARA))?.narrative).toBeNull();
    } finally {
      await db
        .delete(runPersonNarratives)
        .where(
          and(
            eq(runPersonNarratives.runId, DEMO_DOCS_RUN_ID),
            eq(runPersonNarratives.personId, idOf(BARBARA)),
          ),
        );
    }
  });
});

function sumOf(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
