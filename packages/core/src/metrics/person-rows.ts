import type { PrKind } from '../types';
import type { PersonCommitStats } from './commit-aggregate';
import type { PersonId } from './credits';
import type { PrTotals } from './pr-activity';
import { emptyKindCounts } from './pr-activity';
import type { ReviewTotals } from './review-metrics';
import type { ActivityTracker } from './tenure';

/** Rates are `null` below this many effective added lines (METRICS §3.4-§3.5). */
export const MIN_RATE_LINES = 50;

/** `run_person_stats` without the run id. Ownership columns are filled by the blame stage. */
export interface PersonStatsRow {
  personId: PersonId;
  isBot: boolean;
  commits: number;
  linesAddedEffective: number;
  linesDeletedEffective: number;
  linesAddedRaw: number;
  linesDeletedRaw: number;
  linesExcluded: Record<string, number>;
  linesByClass: Record<string, number>;
  linesAddedOwnership: number;
  survivingLines: number;
  survivalRate: number | null;
  survivingShare: number;
  churnLinesSelf: number;
  churnLinesOthers: number;
  churnRate: number | null;
  commitsReverted: number;
  filesTouched: number;
  modulesTouched: number;
  modulesTopOwner: number;
  modulesSoleKnowledge: number;
  prsOpened: number;
  prsMerged: number;
  prsByKind: Record<PrKind, number>;
  prMedianHoursToMerge: number | null;
  issuesClosed: number;
  issuesClosedWeighted: number;
  reviewsSubstantive: number;
  reviewsApprovalOnly: number;
  reviewsTotal: number;
  prsReviewed: number;
  authorsReviewed: number;
  firstResponses: number;
  medianFirstResponseHours: number | null;
  firstContributionAt: Date;
  lastContributionAt: Date;
  tenureDays: number;
  activeWeeks: number;
  activeWeekRatio: number;
}

export interface IssueTotals {
  issuesClosed: number;
  issuesClosedWeighted: number;
}

/**
 * One row per person with any credited activity (METRICS §3-§6), bots included and flagged. The
 * activity tracker decides who has activity and supplies tenure and active weeks; the other inputs
 * contribute their parts, which are zero for a person missing from a map.
 */
export function buildPersonStatsRows(input: {
  activity: ActivityTracker;
  isBot: (personId: PersonId) => boolean;
  commits: ReadonlyMap<PersonId, PersonCommitStats>;
  prs: ReadonlyMap<PersonId, PrTotals>;
  reviews: ReadonlyMap<PersonId, ReviewTotals>;
  issues: ReadonlyMap<PersonId, IssueTotals>;
}): PersonStatsRow[] {
  const rows: PersonStatsRow[] = [];
  for (const personId of input.activity.people()) {
    const tenure = input.activity.tenureOf(personId);
    if (!tenure) continue;
    const commit = input.commits.get(personId);
    const pr = input.prs.get(personId);
    const review = input.reviews.get(personId);
    const issue = input.issues.get(personId);
    const added = commit?.linesAddedEffective ?? 0;
    const churn = (commit?.churnLinesSelf ?? 0) + (commit?.churnLinesOthers ?? 0);
    rows.push({
      personId,
      isBot: input.isBot(personId),
      commits: commit?.commits ?? 0,
      linesAddedEffective: added,
      linesDeletedEffective: commit?.linesDeletedEffective ?? 0,
      linesAddedRaw: commit?.linesAddedRaw ?? 0,
      linesDeletedRaw: commit?.linesDeletedRaw ?? 0,
      linesExcluded: { ...(commit?.linesExcluded ?? zeroExcluded()) },
      linesByClass: { ...(commit?.linesByClass ?? zeroClasses()) },
      linesAddedOwnership: commit?.linesAddedOwnership ?? 0,
      survivingLines: 0,
      survivalRate: null,
      survivingShare: 0,
      churnLinesSelf: commit?.churnLinesSelf ?? 0,
      churnLinesOthers: commit?.churnLinesOthers ?? 0,
      churnRate: added >= MIN_RATE_LINES ? churn / added : null,
      commitsReverted: commit?.commitsReverted ?? 0,
      filesTouched: commit?.filesTouched ?? 0,
      modulesTouched: commit?.modulesTouched ?? 0,
      modulesTopOwner: 0,
      modulesSoleKnowledge: 0,
      prsOpened: pr?.prsOpened ?? 0,
      prsMerged: pr?.prsMerged ?? 0,
      prsByKind: { ...(pr?.prsByKind ?? emptyKindCounts()) },
      prMedianHoursToMerge: pr?.prMedianHoursToMerge ?? null,
      issuesClosed: issue?.issuesClosed ?? 0,
      issuesClosedWeighted: issue?.issuesClosedWeighted ?? 0,
      reviewsSubstantive: review?.reviewsSubstantive ?? 0,
      reviewsApprovalOnly: review?.reviewsApprovalOnly ?? 0,
      reviewsTotal: review?.reviewsTotal ?? 0,
      prsReviewed: review?.prsReviewed ?? 0,
      authorsReviewed: review?.authorsReviewed ?? 0,
      firstResponses: pr?.firstResponses ?? 0,
      medianFirstResponseHours: pr?.medianFirstResponseHours ?? null,
      firstContributionAt: tenure.firstContributionAt,
      lastContributionAt: tenure.lastContributionAt,
      tenureDays: tenure.tenureDays,
      activeWeeks: tenure.activeWeeks,
      activeWeekRatio: tenure.activeWeekRatio,
    });
  }
  return rows;
}

const zeroExcluded = (): Record<string, number> => ({
  generated: 0,
  vendored: 0,
  lockfile: 0,
  binary: 0,
  sweep: 0,
  outlier: 0,
});
const zeroClasses = (): Record<string, number> => ({ source: 0, test: 0, docs: 0, config: 0 });
