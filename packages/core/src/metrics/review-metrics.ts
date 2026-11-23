import type { PersonId } from './credits';

/** One reviewer's reviews of one PR, aggregated from `pr_reviews`. */
export interface ReviewPair {
  reviewerId: PersonId;
  prNumber: number;
  prAuthorId: PersonId | null;
  /** Review submissions by the reviewer on the PR. */
  total: number;
  hasSubstantive: boolean;
  hasApproval: boolean;
  /** Epoch ms of the first substantive review; null when none. */
  firstSubstantiveAt: number | null;
  firstApprovalAt: number | null;
}

export interface ReviewTotals {
  reviewsSubstantive: number;
  reviewsApprovalOnly: number;
  reviewsTotal: number;
  prsReviewed: number;
  authorsReviewed: number;
}

export interface ReviewEvent {
  personId: PersonId;
  kind: 'substantive' | 'approval_only';
  /** First substantive (or, for approval-only, approval) review on the PR. */
  at: number;
}

/**
 * Review metrics per PR, not per submission (METRICS §5.1-§5.2). Reviews of one's own PR and
 * reviews by bots are ignored. A PR counts as `substantive` for a reviewer who left at least one
 * substantive review, else as `approval_only` when the reviewer approved it; `reviewsTotal` counts
 * raw submissions. `authorsReviewed` is the distinct non-bot PR authors, other than the reviewer,
 * whose PRs received a substantive review. Events carry the time that buckets each PR.
 */
export function computeReviewMetrics(
  pairs: readonly ReviewPair[],
  isBot: (personId: PersonId) => boolean,
): { totals: Map<PersonId, ReviewTotals>; events: ReviewEvent[] } {
  const totals = new Map<PersonId, ReviewTotals>();
  const authors = new Map<PersonId, Set<PersonId>>();
  const events: ReviewEvent[] = [];
  for (const pair of pairs) {
    if (isBot(pair.reviewerId) || pair.reviewerId === pair.prAuthorId) continue;
    let entry = totals.get(pair.reviewerId);
    if (!entry) {
      entry = {
        reviewsSubstantive: 0,
        reviewsApprovalOnly: 0,
        reviewsTotal: 0,
        prsReviewed: 0,
        authorsReviewed: 0,
      };
      totals.set(pair.reviewerId, entry);
      authors.set(pair.reviewerId, new Set());
    }
    entry.reviewsTotal += pair.total;
    entry.prsReviewed += 1;
    if (pair.hasSubstantive && pair.firstSubstantiveAt !== null) {
      entry.reviewsSubstantive += 1;
      events.push({ personId: pair.reviewerId, kind: 'substantive', at: pair.firstSubstantiveAt });
      if (pair.prAuthorId !== null && !isBot(pair.prAuthorId)) {
        authors.get(pair.reviewerId)?.add(pair.prAuthorId);
      }
    } else if (pair.hasApproval && pair.firstApprovalAt !== null) {
      entry.reviewsApprovalOnly += 1;
      events.push({ personId: pair.reviewerId, kind: 'approval_only', at: pair.firstApprovalAt });
    }
  }
  for (const [personId, entry] of totals) entry.authorsReviewed = authors.get(personId)?.size ?? 0;
  return { totals, events };
}
