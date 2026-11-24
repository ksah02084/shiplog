import type { PrKind } from '@shiplog/core';
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../client';
import type { RunStageName } from '../schema';
import {
  pullRequests,
  repoNames,
  repos,
  runAreaPersonStats,
  runAreas,
  runPersonNarratives,
  runPersonStats,
  runPersonWeekly,
  runPrCredits,
  runPrs,
  runRepoStats,
  runRepoWeekly,
  runs,
} from '../schema';
import {
  buildPullRequest,
  buildRepo,
  buildRepoName,
  buildRun,
  buildRunArea,
  buildRunAreaPersonStats,
  buildRunPersonNarrative,
  buildRunPersonStats,
  buildRunPersonWeekly,
  buildRunPr,
  buildRunPrCredit,
  buildRunRepoStats,
} from './factories';

// Two more repositories for the demo dataset, so the cross-repository profile and the proof card
// have something to combine (Task 15). They are small and deliberately plain: a public
// repository (`demo/shiplog-docs`) where three of the demo people work and one of them has a
// narrative and another does not, and a private repository (`demo/internal-notes`) that no public
// page may list, count or give an image to. Same people as the main demo repository, so the
// profile of Ada, Grace and Barbara spans two repositories.

export const DEMO_DOCS_NAME = 'shiplog-docs';
export const DEMO_DOCS_REPO_ID = 910_000_011;
export const DEMO_DOCS_RUN_ID = '01900000-0000-7000-8000-000000000011';
export const DEMO_PRIVATE_NAME = 'internal-notes';
export const DEMO_PRIVATE_REPO_ID = 910_000_012;
export const DEMO_PRIVATE_RUN_ID = '01900000-0000-7000-8000-000000000012';

/** Repository ids the demo seed owns besides the main one: its reset deletes them. */
export const DEMO_PROFILE_REPO_IDS = [DEMO_DOCS_REPO_ID, DEMO_PRIVATE_REPO_ID] as const;

const WEEK_MS = 7 * 86_400_000;
const FIRST_WEEK_MS = Date.UTC(2025, 10, 3);
// A day before the main demo run, so the main repository stays first in "recently analyzed".
const FINISHED_AT = new Date('2026-03-01T12:00:00Z');
const STAGES: readonly RunStageName[] = [
  'cloning',
  'scanning_history',
  'resolving_identities',
  'fetching_github',
  'aggregating',
  'analyzing_ownership',
  'summarizing',
];

interface Contributor {
  /** Index in the demo roster (the order `insertPeople` returned). */
  member: number;
  /** Weeks of the repository (0 = its first) in which the person was active. */
  weeks: readonly number[];
  /** Merged PRs the person authored, by kind. */
  kinds: readonly PrKind[];
  reviews: number;
  /** Share of the repository's source lines the person holds. */
  share: number;
  narrative: boolean;
}

interface MiniRepo {
  id: number;
  runId: string;
  name: string;
  isPrivate: boolean;
  description: string;
  /** The module the repository's code lives in. */
  module: string;
  contributors: readonly Contributor[];
}

const MINI_REPOS: readonly MiniRepo[] = [
  {
    id: DEMO_DOCS_REPO_ID,
    runId: DEMO_DOCS_RUN_ID,
    name: DEMO_DOCS_NAME,
    isPrivate: false,
    description: 'Documentation site and guides for the demo project.',
    module: 'site',
    contributors: [
      {
        member: 1,
        weeks: [0, 1, 2, 3, 4, 6, 7, 8, 9],
        kinds: ['docs', 'docs', 'feat', 'docs', 'fix', 'docs', 'chore'],
        reviews: 6,
        share: 0.46,
        narrative: true,
      },
      {
        member: 0,
        weeks: [2, 3, 4, 5, 8, 9, 10, 11],
        kinds: ['feat', 'docs', 'refactor', 'fix'],
        reviews: 3,
        share: 0.3,
        narrative: false,
      },
      {
        member: 5,
        weeks: [1, 3, 5, 7, 9, 11],
        kinds: ['docs', 'docs'],
        reviews: 11,
        share: 0.16,
        narrative: false,
      },
    ],
  },
  {
    id: DEMO_PRIVATE_REPO_ID,
    runId: DEMO_PRIVATE_RUN_ID,
    name: DEMO_PRIVATE_NAME,
    isPrivate: true,
    description: 'Internal notes. Must never appear on a public page.',
    module: 'notes',
    contributors: [
      {
        member: 0,
        weeks: [0, 1, 2, 3, 4, 5],
        kinds: ['feat', 'fix', 'feat', 'chore'],
        reviews: 2,
        share: 0.7,
        narrative: true,
      },
      {
        member: 2,
        weeks: [1, 2, 4],
        kinds: ['fix', 'docs'],
        reviews: 1,
        share: 0.2,
        narrative: false,
      },
    ],
  },
];

const weekDate = (index: number) => new Date(FIRST_WEEK_MS + index * WEEK_MS);
const weekKey = (index: number) => weekDate(index).toISOString().slice(0, 10);
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

function stagesOf(finishedAt: Date) {
  const started = finishedAt.getTime() - 20 * 60_000;
  return Object.fromEntries(
    STAGES.map((name, index) => [
      name,
      {
        status: 'done' as const,
        startedAt: new Date(started + index * 150_000).toISOString(),
        finishedAt: new Date(started + (index + 1) * 150_000).toISOString(),
        attempts: 1,
      },
    ]),
  );
}

interface PlannedPr {
  number: number;
  kind: PrKind;
  author: Contributor;
  week: number;
}

/** Merged PRs of the repository: each contributor's kinds spread over their active weeks. */
function planPrs(repo: MiniRepo): PlannedPr[] {
  const planned: PlannedPr[] = [];
  let number = 0;
  for (const author of repo.contributors) {
    author.kinds.forEach((kind, index) => {
      number += 1;
      const week = author.weeks[index % author.weeks.length] ?? 0;
      planned.push({ number, kind, author, week });
    });
  }
  return planned;
}

async function insertMiniRepo(db: Db, repo: MiniRepo, personIds: readonly number[]): Promise<void> {
  const personOf = (member: number) => {
    const id = personIds[member];
    if (id === undefined) throw new Error(`seed: no person at ${member}`);
    return id;
  };
  const lastWeek = Math.max(...repo.contributors.flatMap((c) => c.weeks));
  await db.insert(repos).values(
    buildRepo({
      id: repo.id,
      nodeId: `R_${repo.id}`,
      owner: 'demo',
      name: repo.name,
      description: repo.description,
      isPrivate: repo.isPrivate,
      primaryLanguage: 'Markdown',
      ghCreatedAt: weekDate(0),
      ghPushedAt: weekDate(lastWeek),
    }),
  );
  await db.insert(repoNames).values(
    buildRepoName({
      repoId: repo.id,
      ownerLower: 'demo',
      nameLower: repo.name,
      lastSeenAt: FINISHED_AT,
    }),
  );
  await db.insert(runs).values(
    buildRun({
      id: repo.runId,
      repoId: repo.id,
      requestedOwner: 'demo',
      requestedName: repo.name,
      requestedKey: `demo/${repo.name}`,
      status: 'ready',
      stage: 'summarizing',
      stages: stagesOf(FINISHED_AT),
      headSha: repo.runId.replaceAll('-', '').padEnd(40, 'a'),
      githubSyncedAt: FINISHED_AT,
      ownershipMethod: 'full',
      ownershipCoverage: 1,
      llmProvider: 'seed',
      llmFastModel: 'seed-fast',
      llmSmartModel: 'seed-smart',
      createdAt: new Date(FINISHED_AT.getTime() - 25 * 60_000),
      startedAt: new Date(FINISHED_AT.getTime() - 20 * 60_000),
      finishedAt: FINISHED_AT,
    }),
  );

  const prs = planPrs(repo);
  const rootLines = 1000;
  const moduleLines = 900;
  const activityOf = (member: Contributor, week: number) => ({
    commits: 2 + ((week + member.member) % 3),
    added: 60 + ((week * 17 + member.member * 31) % 90),
  });

  await db.insert(runPersonWeekly).values(
    repo.contributors.flatMap((member) =>
      member.weeks.map((week) => {
        const merged = prs.filter((pr) => pr.author === member && pr.week === week);
        const { commits, added } = activityOf(member, week);
        const byKind = (kind: PrKind) => merged.filter((pr) => pr.kind === kind).length;
        return buildRunPersonWeekly({
          runId: repo.runId,
          personId: personOf(member.member),
          week: weekKey(week),
          commits,
          linesAddedEffective: added,
          linesDeletedEffective: Math.round(added * 0.3),
          survivingLines: Math.round(added * 0.6),
          linesAddedOwnership: added,
          prsOpened: merged.length,
          prsMerged: merged.length,
          prsMergedFeat: byKind('feat'),
          prsMergedFix: byKind('fix'),
          prsMergedRefactor: byKind('refactor'),
          prsMergedPerf: byKind('perf'),
          prsMergedTest: byKind('test'),
          prsMergedDocs: byKind('docs'),
          prsMergedChore: byKind('chore'),
          prsMergedOther: byKind('other'),
          // The reviews are spread over the first weeks the person is active.
          reviewsSubstantive: member.weeks.indexOf(week) < member.reviews ? 1 : 0,
        });
      }),
    ),
  );

  await db.insert(runPersonStats).values(
    repo.contributors.map((member) => {
      const rows = member.weeks.map((week) => activityOf(member, week));
      const added = sum(rows.map((row) => row.added));
      const mine = prs.filter((pr) => pr.author === member);
      const byKind: Record<string, number> = {};
      for (const pr of mine) byKind[pr.kind] = (byKind[pr.kind] ?? 0) + 1;
      const first = weekDate(Math.min(...member.weeks));
      const last = weekDate(Math.max(...member.weeks));
      return buildRunPersonStats({
        runId: repo.runId,
        personId: personOf(member.member),
        commits: sum(rows.map((row) => row.commits)),
        linesAddedEffective: added,
        linesDeletedEffective: Math.round(added * 0.3),
        linesAddedOwnership: added,
        survivingLines: Math.round(added * 0.6),
        survivingShare: member.share,
        prsOpened: mine.length,
        prsMerged: mine.length,
        prsByKind: byKind,
        reviewsSubstantive: Math.min(member.reviews, member.weeks.length),
        reviewsTotal: Math.min(member.reviews, member.weeks.length),
        issuesClosed: mine.filter((pr) => pr.kind === 'fix').length,
        firstContributionAt: first,
        lastContributionAt: last,
        tenureDays: Math.round((last.getTime() - first.getTime()) / 86_400_000),
        activeWeeks: member.weeks.length,
        activeWeekRatio: member.weeks.length / (lastWeek + 1),
      });
    }),
  );

  await db.insert(pullRequests).values(
    prs.map((pr) =>
      buildPullRequest({
        repoId: repo.id,
        number: pr.number,
        ghId: repo.id * 1000 + pr.number,
        nodeId: `PR_${repo.id}_${pr.number}`,
        title: `${pr.kind}: ${repo.module} change ${pr.number}`,
        authorPersonId: personOf(pr.author.member),
        mergedAt: new Date(weekDate(pr.week).getTime() + 2 * 86_400_000),
        createdAt: new Date(weekDate(pr.week).getTime() + 86_400_000),
        updatedAtGh: new Date(weekDate(pr.week).getTime() + 2 * 86_400_000),
        convType: pr.kind,
      }),
    ),
  );
  await db.insert(runPrs).values(
    prs.map((pr) =>
      buildRunPr({
        runId: repo.runId,
        prNumber: pr.number,
        kind: pr.kind,
        primaryAreaId: 1,
        moduleAreaIds: [1],
      }),
    ),
  );
  await db.insert(runPrCredits).values(
    prs.map((pr) =>
      buildRunPrCredit({
        runId: repo.runId,
        prNumber: pr.number,
        personId: personOf(pr.author.member),
        role: 'author',
      }),
    ),
  );

  await db.insert(runAreas).values([
    buildRunArea({
      runId: repo.runId,
      id: 0,
      path: '',
      depth: 0,
      parentId: null,
      name: repo.name,
      isModule: true,
      moduleKind: 'root',
      fileCount: 12,
      ownershipLines: rootLines,
      survivingAttributedLines: rootLines * 0.92,
      contributors: repo.contributors.length,
      commits: sum(repo.contributors.flatMap((m) => m.weeks.map((w) => activityOf(m, w).commits))),
      moduleOwnershipLines: rootLines - moduleLines,
      firstActivityAt: weekDate(0),
      lastActivityAt: weekDate(lastWeek),
      busFactor: null,
    }),
    buildRunArea({
      runId: repo.runId,
      id: 1,
      path: repo.module,
      depth: 1,
      parentId: 0,
      name: repo.module,
      isModule: true,
      moduleKind: 'top_level',
      fileCount: 9,
      ownershipLines: moduleLines,
      moduleOwnershipLines: moduleLines,
      survivingAttributedLines: moduleLines * 0.92,
      contributors: repo.contributors.length,
      commits: 12,
      firstActivityAt: weekDate(0),
      lastActivityAt: weekDate(lastWeek),
      busFactor: 1,
      topOwnerPersonId: personOf(repo.contributors[0]?.member ?? 0),
      topOwnerShare: repo.contributors[0]?.share ?? 0,
      topOwnerLastActiveAt: weekDate(lastWeek),
      risk: 'none',
    }),
  ]);
  await db.insert(runAreaPersonStats).values(
    repo.contributors.flatMap((member) =>
      [0, 1].map((areaId) =>
        buildRunAreaPersonStats({
          runId: repo.runId,
          areaId,
          personId: personOf(member.member),
          survivingLines: (areaId === 0 ? rootLines : moduleLines) * member.share,
          survivingShare: member.share,
        }),
      ),
    ),
  );

  const kinds: Record<string, number> = {};
  for (const pr of prs) kinds[pr.kind] = (kinds[pr.kind] ?? 0) + 1;
  await db.insert(runRepoStats).values(
    buildRunRepoStats({
      runId: repo.runId,
      contributors: repo.contributors.length,
      commits: sum(repo.contributors.flatMap((m) => m.weeks.map((w) => activityOf(m, w).commits))),
      prsMerged: prs.length,
      prsByKind: kinds,
      reviewsSubstantive: sum(repo.contributors.map((m) => Math.min(m.reviews, m.weeks.length))),
      ownershipLinesTotal: rootLines,
      survivingLinesAttributed: rootLines * 0.92,
      firstCommitAt: weekDate(0),
      lastCommitAt: weekDate(lastWeek),
      modulesCount: 2,
    }),
  );
  const weeks = [...new Set(repo.contributors.flatMap((member) => member.weeks))].sort(
    (a, b) => a - b,
  );
  await db.insert(runRepoWeekly).values(
    weeks.map((week) => {
      const active = repo.contributors.filter((member) => member.weeks.includes(week));
      return {
        runId: repo.runId,
        week: weekKey(week),
        commits: sum(active.map((member) => activityOf(member, week).commits)),
        prsMerged: prs.filter((pr) => pr.week === week).length,
        linesAddedEffective: sum(active.map((member) => activityOf(member, week).added)),
        linesDeletedEffective: sum(
          active.map((member) => Math.round(activityOf(member, week).added * 0.3)),
        ),
        issuesClosed: 0,
        reviewsSubstantive: active.filter((member) => member.weeks.indexOf(week) < member.reviews)
          .length,
        contributors: active.length,
      };
    }),
  );

  const narrated = repo.contributors.filter((member) => member.narrative);
  if (narrated.length > 0) {
    await db.insert(runPersonNarratives).values(
      narrated.map((member) => {
        const mine = prs.filter((pr) => pr.author === member).map((pr) => pr.number);
        return buildRunPersonNarrative({
          runId: repo.runId,
          personId: personOf(member.member),
          llmCacheKey: `seed-profile-${repo.id}-${member.member}`,
          provider: 'seed',
          model: 'seed-smart',
          narrative: {
            headline: {
              text: `Kept the ${repo.module} content accurate and easy to follow.`,
              prs: mine.slice(0, 1),
            },
            themes: [
              {
                title: 'Guides and reference',
                description: 'Wrote and revised pages that explain how the project is used.',
                prs: mine.slice(0, 3),
              },
              {
                title: 'Upkeep',
                description: 'Small fixes that keep examples and links working.',
                prs: mine.slice(-2),
              },
            ],
            notable: [],
          },
          claimsTotal: 3,
          claimsDropped: 0,
          generatedAt: new Date('2026-03-02T11:50:00Z'),
        });
      }),
    );
  }

  await db
    .update(repos)
    .set({
      currentRunId: repo.runId,
      lastAnalyzedSha: repo.runId.replaceAll('-', '').padEnd(40, 'a'),
    })
    .where(eq(repos.id, repo.id));
}

/** Removes the profile repositories of a previous seed (their runs and run tables cascade). */
export async function resetDemoProfiles(db: Db): Promise<void> {
  await db.delete(repos).where(inArray(repos.id, [...DEMO_PROFILE_REPO_IDS]));
}

/**
 * Adds the public documentation repository and the private notes repository, whose contributors are
 * demo people (`personIds` as `seedDemo` created them).
 */
export async function seedDemoProfiles(db: Db, personIds: readonly number[]): Promise<void> {
  await resetDemoProfiles(db);
  for (const repo of MINI_REPOS) await insertMiniRepo(db, repo, personIds);
}
