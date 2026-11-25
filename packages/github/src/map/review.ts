import { isSubstantiveReview, type ReviewState, reviewBodyLength } from '@shiplog/core';
import type { ReviewNode } from '../queries/pull-requests';
import type { PrReview } from '../types';
import { mapActor } from './actor';

const REVIEW_STATES: Record<Exclude<ReviewNode['state'], 'PENDING'>, ReviewState> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
};

/** Maps a review; pending (unsubmitted) reviews are not stored and yield null. */
export function mapReview(node: ReviewNode): PrReview | null {
  if (node.state === 'PENDING' || node.submittedAt === null) return null;
  const state = REVIEW_STATES[node.state];
  const inlineCommentCount = node.comments.totalCount;
  return {
    ghId: node.databaseId,
    reviewer: mapActor(node.author),
    state,
    submittedAt: node.submittedAt,
    inlineCommentCount,
    bodyLength: reviewBodyLength(node.body),
    isSubstantive: isSubstantiveReview({ state, inlineCommentCount, body: node.body }),
  };
}
