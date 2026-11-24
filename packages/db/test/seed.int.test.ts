import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  getLatestRunByName,
  getPersonInRepo,
  listRecentRepos,
  resolvePersonInRun,
} from '../src/read';
import {
  people,
  repos,
  runAreaPersonStats,
  runAreaPersonWeekly,
  runAreas,
  runEvents,
  runFeatureClusters,
  runFiles,
  runPersonNarratives,
  runPersonStats,
  runPersonWeekly,
  runPrCredits,
  runPrs,
  runRepoStats,
  runRepoWeekly,
  runs,
} from '../src/schema';
import {
  DEMO_CURRENT_RUN_ID,
  DEMO_LEGACY_NAME,
  DEMO_PREVIOUS_RUN_ID,
  resetDb,
  seedDemo,
  setupTestDb,
} from '../src/testing';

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

const RUN_TABLES = {
  runEvents,
  runRepoStats,
  runRepoWeekly,
  runFiles,
  runAreas,
  runAreaPersonStats,
  runAreaPersonWeekly,
  runPersonStats,
  runPersonWeekly,
  runPrs,
  runPrCredits,
  runFeatureClusters,
  runPersonNarratives,
};

describe('seedDemo', () => {
  test('populates every run table for both runs and points the repo at the current run', async () => {
    const seeded = await seedDemo(db);
    expect(seeded.personIds).toHaveLength(12);
    expect(seeded.currentRunId).toBe(DEMO_CURRENT_RUN_ID);

    for (const [name, table] of Object.entries(RUN_TABLES)) {
      for (const runId of [DEMO_PREVIOUS_RUN_ID, DEMO_CURRENT_RUN_ID]) {
        const [row] = await db.select({ n: count() }).from(table).where(eq(table.runId, runId));
        expect(row?.n, `${name} for ${runId}`).toBeGreaterThan(0);
      }
    }

    const [repo] = await db.select().from(repos).where(eq(repos.id, seeded.repoId));
    expect(repo?.currentRunId).toBe(DEMO_CURRENT_RUN_ID);
    const statuses = await db.select({ status: runs.status }).from(runs);
    // Two runs of the main repository, one each of the docs and the private notes repositories.
    expect(statuses.map((row) => row.status)).toEqual(['ready', 'ready', 'ready', 'ready']);
  });

  test('is idempotent and deterministic', async () => {
    await seedDemo(db);
    const first = await db
      .select()
      .from(runPersonStats)
      .where(eq(runPersonStats.runId, DEMO_CURRENT_RUN_ID));
    await seedDemo(db);
    const second = await db
      .select()
      .from(runPersonStats)
      .where(eq(runPersonStats.runId, DEMO_CURRENT_RUN_ID));
    const strip = (rows: typeof first) =>
      rows.map(({ personId: _personId, ...rest }) => rest).sort((a, b) => b.commits - a.commits);
    expect(strip(second)).toEqual(strip(first));
  });

  test('keeps shares consistent and flags a single-owner and an orphaned module', async () => {
    await seedDemo(db);
    const areas = await db.select().from(runAreas).where(eq(runAreas.runId, DEMO_CURRENT_RUN_ID));
    const atRisk = areas.filter((area) => area.risk !== 'none');
    expect(atRisk.map((area) => [area.path, area.risk]).sort()).toEqual([
      ['apps/web', 'single_owner'],
      ['packages/legacy', 'orphaned'],
    ]);

    const owners = await db
      .select()
      .from(runAreaPersonStats)
      .where(eq(runAreaPersonStats.runId, DEMO_CURRENT_RUN_ID));
    // A share is over all of the area's source and test lines, attributed or not (METRICS 7.1):
    // the owners of an area hold its surviving lines over its ownership lines, so they hold at
    // most all of it, and the root's share is each person's share of current code.
    const linesOf = new Map(areas.map((area) => [area.id, area.ownershipLines]));
    for (const row of owners) {
      expect(row.survivingShare, `area ${row.areaId}`).toBeCloseTo(
        row.survivingLines / (linesOf.get(row.areaId) ?? 1),
        10,
      );
    }
    const rootShare = owners
      .filter((row) => row.areaId === 0)
      .reduce((total, row) => total + row.survivingShare, 0);
    expect(rootShare).toBeGreaterThan(0.5);
    expect(rootShare).toBeLessThanOrEqual(1);
    const stats = await db
      .select()
      .from(runPersonStats)
      .where(eq(runPersonStats.runId, DEMO_CURRENT_RUN_ID));
    for (const row of stats.filter((person) => person.survivingLines > 0)) {
      const root = owners.find((owner) => owner.areaId === 0 && owner.personId === row.personId);
      expect(row.survivingShare, `person ${row.personId}`).toBeCloseTo(
        root?.survivingShare ?? 0,
        10,
      );
    }
  });
});

describe('run_repo_weekly in the demo seed', () => {
  test('its sums are the non-bot all-time figures', async () => {
    await seedDemo(db);
    for (const runId of [DEMO_PREVIOUS_RUN_ID, DEMO_CURRENT_RUN_ID]) {
      const weekly = await db.select().from(runRepoWeekly).where(eq(runRepoWeekly.runId, runId));
      const people = await db.select().from(runPersonStats).where(eq(runPersonStats.runId, runId));
      const humans = people.filter((person) => !person.isBot);
      const [stats] = await db.select().from(runRepoStats).where(eq(runRepoStats.runId, runId));
      const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
      expect(sum(weekly.map((row) => row.commits))).toBe(stats?.commits);
      expect(sum(weekly.map((row) => row.prsMerged))).toBe(stats?.prsMerged);
      expect(sum(weekly.map((row) => row.reviewsSubstantive))).toBe(stats?.reviewsSubstantive);
      expect(sum(weekly.map((row) => row.linesAddedEffective))).toBeCloseTo(
        sum(humans.map((person) => person.linesAddedEffective)),
        6,
      );
      expect(sum(weekly.map((row) => row.linesDeletedEffective))).toBeCloseTo(
        sum(humans.map((person) => person.linesDeletedEffective)),
        6,
      );
    }
  });
});

describe('demo repository names', () => {
  test('the legacy name resolves to the same repository and runs', async () => {
    await seedDemo(db);
    const byLegacy = await getLatestRunByName(db, { owner: 'demo', name: DEMO_LEGACY_NAME });
    expect(byLegacy?.id).toBe(DEMO_CURRENT_RUN_ID);
    expect(byLegacy?.repo).toEqual({ owner: 'demo', name: 'shiplog-demo' });
  });
});

describe('listRecentRepos', () => {
  test('lists public repositories with live data, newest first', async () => {
    await seedDemo(db);
    const list = await listRecentRepos(db, 5);
    // The private notes repository is not listed.
    expect(list.map((repo) => repo.name)).toEqual(['shiplog-demo', 'shiplog-docs']);
    expect(list[0]).toMatchObject({ owner: 'demo', name: 'shiplog-demo' });
    expect(list[0]?.contributors).toBeGreaterThan(5);
    expect(list[0]?.asOf.toISOString()).toBe('2026-03-02T12:00:00.000Z');
  });

  test('omits private repositories and repositories without a live run', async () => {
    await seedDemo(db);
    await db.update(repos).set({ isPrivate: true });
    expect(await listRecentRepos(db, 5)).toEqual([]);
    await db.update(repos).set({ isPrivate: false, currentRunId: null });
    expect(await listRecentRepos(db, 5)).toEqual([]);
  });
});

describe('demo seed and the person profile', () => {
  const profile = async (
    slug: string,
    tab: 'overview' | 'prs' | 'reviews' | 'areas' = 'overview',
  ) => {
    const person = await resolvePersonInRun(db, { runId: DEMO_CURRENT_RUN_ID, slug });
    if (!person) throw new Error(`no ${slug}`);
    const result = await getPersonInRepo(db, {
      runId: DEMO_CURRENT_RUN_ID,
      personId: person.personId,
      range: 'all',
      tab,
    });
    if (!result) throw new Error(`no profile for ${slug}`);
    return result;
  };
  const overview = async (slug: string) => {
    const result = await profile(slug);
    if (result.tab !== 'overview') throw new Error('wrong tab');
    return result.overview;
  };

  test('exercises a typical profile with every element', async () => {
    await seedDemo(db);
    const ada = await overview('ada-l');
    expect(ada.narrative?.headline?.text).toContain('Ada Lovelace');
    expect(ada.narrative?.notable.length).toBeGreaterThan(0);
    expect(ada.clusters.length).toBeGreaterThan(0);
    expect(ada.collaborators.reviews.length).toBeGreaterThan(0);
    expect(ada.collaborators.reviewedBy.length).toBeGreaterThan(0);
    expect(ada.evidence.footprintAreas.length).toBeGreaterThan(0);
    expect(ada.evidence.largestPrs.length).toBeGreaterThan(0);
    expect(ada.evidence.closedIssues.length).toBeGreaterThan(0);
    expect(ada.evidence.reviewedPrs.length).toBeGreaterThan(0);
    expect(ada.facts.issuesClosed).toBeGreaterThan(0);
    // Ada is the sole owner of the single-owner module.
    expect(ada.evidence.soleKnowledge.map((m) => [m.path, m.risk])).toEqual([
      ['apps/web', 'single_owner'],
    ]);
    expect(ada.facts.modulesSoleKnowledge).toBe(ada.evidence.soleKnowledgeTotal);
  });

  test('has a reviewer-first person, an orphaned-module owner, an unlinked person and co-authored work', async () => {
    await seedDemo(db);
    const barbara = await overview('barbara-l');
    expect(barbara.facts.reviewsSubstantive).toBeGreaterThanOrEqual(2 * barbara.facts.prsMerged);
    expect(barbara.facts.reviewsApprovalOnly).toBeGreaterThan(0);
    const dennis = await overview('dennis-r');
    expect(dennis.evidence.soleKnowledge.map((m) => [m.path, m.risk])).toEqual([
      ['packages/legacy', 'orphaned'],
    ]);
    expect(dennis.facts.modulesSoleKnowledge).toBe(1);

    const [unlinked] = await db
      .select()
      .from(people)
      .where(eq(people.unlinkedKey, 'demo-unlinked-key'));
    const person = await resolvePersonInRun(db, {
      runId: DEMO_CURRENT_RUN_ID,
      slug: `~${unlinked?.id}`,
    });
    expect(person).toMatchObject({ kind: 'unlinked', login: null });
    // Their only credit is as a co-author: no PR opened, none authored.
    const prs = await profile(`~${unlinked?.id}`, 'prs');
    expect(prs.tab === 'prs' && prs.prs.total).toBeGreaterThan(0);
    expect(prs.tab === 'prs' && prs.prs.rows.every((row) => row.role === 'coauthor')).toBe(true);
    const unlinkedFacts = await overview(`~${unlinked?.id}`);
    expect(unlinkedFacts.facts.prsOpened).toBe(0);

    // Somebody is credited as a co-author.
    const roles = await Promise.all(
      ['ada-l', 'grace-h', 'linus-t', 'margaret-h', 'dennis-r', 'barbara-l'].map(async (slug) => {
        const result = await profile(slug, 'prs');
        return result.tab === 'prs' ? result.prs.rows.map((row) => row.role) : [];
      }),
    );
    expect(roles.flat()).toContain('coauthor');
  });

  test('the profile counts agree with the person stats for every person of the demo', async () => {
    await seedDemo(db);
    const stats = await db
      .select()
      .from(runPersonStats)
      .where(eq(runPersonStats.runId, DEMO_CURRENT_RUN_ID));
    for (const row of stats) {
      const prs = await getPersonInRepo(db, {
        runId: DEMO_CURRENT_RUN_ID,
        personId: row.personId,
        range: 'all',
        tab: 'prs',
      });
      const reviews = await getPersonInRepo(db, {
        runId: DEMO_CURRENT_RUN_ID,
        personId: row.personId,
        range: 'all',
        tab: 'reviews',
      });
      expect(prs?.tab === 'prs' && prs.prs.total, `prs of ${row.personId}`).toBe(row.prsMerged);
      expect(
        reviews?.tab === 'reviews' && reviews.reviews.total,
        `reviews of ${row.personId}`,
      ).toBe(row.reviewsSubstantive + row.reviewsApprovalOnly);
    }
  });
});
