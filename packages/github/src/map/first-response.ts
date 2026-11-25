import type { GithubActor } from '@shiplog/core';
import type { FirstResponse, PrReview } from '../types';

export interface PrComment {
  createdAt: Date;
  author: GithubActor | null;
}

/**
 * The earliest submitted review or conversation comment by a non-bot account other than the PR
 * author (METRICS §5.3). Deleted accounts cannot be attributed and are skipped.
 */
export function computeFirstResponse(
  author: GithubActor | null,
  reviews: readonly PrReview[],
  comments: readonly PrComment[],
): FirstResponse | null {
  const events = [
    ...reviews.map((review) => ({ at: review.submittedAt, actor: review.reviewer })),
    ...comments.map((comment) => ({ at: comment.createdAt, actor: comment.author })),
  ];
  let first: FirstResponse | null = null;
  for (const { at, actor } of events) {
    if (!actor || actor.isBot || actor.id === author?.id) continue;
    if (first === null || at.getTime() < first.at.getTime()) first = { at, actor };
  }
  return first;
}
