import type { PersonId } from './credits';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WEIGHT = 5;

export interface IssueInput {
  number: number;
  /** `open` or `closed`. */
  state: string;
  /** `completed`, `not_planned`, `reopened` or null. */
  stateReason: string | null;
  closedAt: number | null;
  commentCount: number;
  reactionCount: number;
  participantCount: number;
}

export interface MergedPrForIssues {
  number: number;
  mergedAt: number;
  credits: readonly PersonId[];
  /** Same-repo issues from `closingIssuesReferences`. */
  issueNumbers: readonly number[];
}

export interface IssueCredit {
  personId: PersonId;
  issueNumber: number;
  /** The earliest qualifying PR credited to the person; its merge time buckets the issue. */
  prNumber: number;
  mergedAt: number;
  weight: number;
}

/** `min(5, 1 + log2(1 + engagement))`, `engagement = comments + reactions + max(0, participants - 1)` (METRICS §4.4). */
export function issueWeight(
  issue: Pick<IssueInput, 'commentCount' | 'reactionCount' | 'participantCount'>,
): number {
  const engagement =
    issue.commentCount + issue.reactionCount + Math.max(0, issue.participantCount - 1);
  return Math.min(MAX_WEIGHT, 1 + Math.log2(1 + engagement));
}

/**
 * Issues closed via PRs (METRICS §4.4). A PR closes an issue for each of its credited persons when
 * the PR lists it, the issue is closed with a reason other than `not_planned`, and it closed no
 * earlier than a day before the PR merged. Each issue counts once per person; when several PRs
 * qualify, the earliest merged one wins. Ordered by person, then issue.
 */
export function computeIssueCredits(
  prs: readonly MergedPrForIssues[],
  issues: ReadonlyMap<number, IssueInput>,
): IssueCredit[] {
  const credits = new Map<string, IssueCredit>();
  const ordered = [...prs].sort((a, b) => a.mergedAt - b.mergedAt || a.number - b.number);
  for (const pr of ordered) {
    for (const issueNumber of pr.issueNumbers) {
      const issue = issues.get(issueNumber);
      if (
        issue?.state !== 'closed' ||
        issue.stateReason === 'not_planned' ||
        issue.closedAt === null ||
        issue.closedAt < pr.mergedAt - DAY_MS
      ) {
        continue;
      }
      for (const personId of pr.credits) {
        const key = `${personId}:${issueNumber}`;
        if (credits.has(key)) continue;
        credits.set(key, {
          personId,
          issueNumber,
          prNumber: pr.number,
          mergedAt: pr.mergedAt,
          weight: issueWeight(issue),
        });
      }
    }
  }
  return [...credits.values()].sort(
    (a, b) => a.personId - b.personId || a.issueNumber - b.issueNumber,
  );
}
