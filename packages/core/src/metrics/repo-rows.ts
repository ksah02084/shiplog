import type { PrKind } from '../types';
import type { RepoCommitStats } from './commit-aggregate';
import type { PersonId } from './credits';
import type { IssueCredit } from './issues';
import type { PersonStatsRow } from './person-rows';
import { emptyKindCounts } from './pr-activity';

/** `run_repo_stats` without the run id. Ownership columns are filled by the blame stage. */
export interface RepoStatsRow {
  contributors: number;
  botsExcluded: number;
  unlinkedPeople: number;
  commits: number;
  linesAddedEffective: number;
  linesDeletedEffective: number;
  linesExcluded: Record<string, number>;
  linesByClass: Record<string, number>;
  ownershipLinesTotal: number;
  survivingLinesAttributed: number;
  prsMerged: number;
  prsByKind: Record<PrKind, number>;
  reviewsSubstantive: number;
  issuesClosed: number;
  firstCommitAt: Date | null;
  lastCommitAt: Date | null;
  modulesCount: number;
  modulesAtRisk: number;
  headFilesByClass: Record<string, number>;
}

/**
 * Merged PRs of the repository by kind: a PR counts when at least one credited person is not a
 * bot. Shared by `buildRepoStatsRow` and the summarizing stage's kind update.
 */
export function countMergedPrsByKind(
  mergedPrs: readonly { kind: PrKind; credits: readonly PersonId[] }[],
  isBot: (personId: PersonId) => boolean,
): { prsMerged: number; prsByKind: Record<PrKind, number> } {
  const prsByKind = emptyKindCounts();
  let prsMerged = 0;
  for (const pr of mergedPrs) {
    if (pr.credits.every(isBot)) continue;
    prsMerged += 1;
    prsByKind[pr.kind] += 1;
  }
  return { prsMerged, prsByKind };
}

/**
 * Repository totals. Counts of people, commits, PRs, reviews and issues leave bots out; line
 * totals keep bot lines so that the shares of humans sum to at most 100% (METRICS §2.3).
 * `mergedPrs` lists each merged PR with its kind and credited persons; a PR counts when at least
 * one credited person is not a bot, as does an issue closed through such a PR.
 */
export function buildRepoStatsRow(input: {
  commits: RepoCommitStats;
  people: readonly PersonStatsRow[];
  personKinds: ReadonlyMap<PersonId, 'user' | 'bot' | 'unlinked'>;
  mergedPrs: readonly { kind: PrKind; credits: readonly PersonId[] }[];
  issueCredits: readonly IssueCredit[];
  isBot: (personId: PersonId) => boolean;
  ownershipLinesTotal: number;
  modulesCount: number;
  headFilesByClass: Record<string, number>;
}): RepoStatsRow {
  const humans = input.people.filter((person) => !person.isBot);
  const { prsMerged, prsByKind } = countMergedPrsByKind(input.mergedPrs, input.isBot);
  const issues = new Set(
    input.issueCredits.filter((credit) => !input.isBot(credit.personId)).map((c) => c.issueNumber),
  );
  const { commits } = input;
  return {
    contributors: humans.length,
    botsExcluded: input.people.length - humans.length,
    unlinkedPeople: humans.filter((person) => input.personKinds.get(person.personId) === 'unlinked')
      .length,
    commits: commits.commits,
    linesAddedEffective: commits.linesAddedEffective,
    linesDeletedEffective: commits.linesDeletedEffective,
    linesExcluded: { ...commits.linesExcluded },
    linesByClass: { ...commits.linesByClass },
    ownershipLinesTotal: input.ownershipLinesTotal,
    survivingLinesAttributed: 0,
    prsMerged,
    prsByKind,
    reviewsSubstantive: humans.reduce((sum, person) => sum + person.reviewsSubstantive, 0),
    issuesClosed: issues.size,
    firstCommitAt: commits.firstCommitAt === null ? null : new Date(commits.firstCommitAt),
    lastCommitAt: commits.lastCommitAt === null ? null : new Date(commits.lastCommitAt),
    modulesCount: input.modulesCount,
    modulesAtRisk: 0,
    headFilesByClass: input.headFilesByClass,
  };
}
