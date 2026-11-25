import type { PullRequestNode } from '../queries/pull-requests';
import type { PrListItem } from '../types';
import { mapActor } from './actor';
import { computeFirstResponse } from './first-response';
import { mapReview } from './review';

/** Descriptions are LLM input only; the first 16 KB are kept (DATA_MODEL `body_excerpt`). */
export const BODY_EXCERPT_LIMIT = 16_384;

const STATES = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' } as const;

/** Cuts at the limit without leaving half a surrogate pair and drops NUL, which text columns reject. */
export function bodyExcerpt(body: string | null): string | null {
  if (!body) return null;
  let text = body.replaceAll('\0', '');
  if (text.length > BODY_EXCERPT_LIMIT) {
    text = text.slice(0, BODY_EXCERPT_LIMIT);
    const last = text.charCodeAt(text.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
  }
  return text || null;
}

/**
 * Maps a PR node whose reviews are complete. `repoFullName` is the repository's current
 * `nameWithOwner`, used to keep only same-repository closing issues (DATA_MODEL `pr_issue_links`).
 */
export function mapPullRequest(node: PullRequestNode, repoFullName: string): PrListItem {
  const author = mapActor(node.author);
  const reviews = node.reviews.nodes.flatMap((review) => mapReview(review) ?? []);
  const comments = node.comments.nodes.map((comment) => ({
    createdAt: comment.createdAt,
    author: mapActor(comment.author),
  }));
  const repo = repoFullName.toLowerCase();
  return {
    ghId: node.databaseId,
    nodeId: node.id,
    number: node.number,
    title: node.title,
    bodyExcerpt: bodyExcerpt(node.body),
    state: STATES[node.state],
    isDraft: node.isDraft,
    author,
    mergedBy: mapActor(node.mergedBy),
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    mergedAt: node.mergedAt,
    closedAt: node.closedAt,
    mergeCommitSha: node.mergeCommit?.oid ?? null,
    baseRef: node.baseRefName,
    additions: node.additions,
    deletions: node.deletions,
    changedFiles: node.changedFiles,
    labels: node.labels.map((label) => label.name.toLowerCase()),
    closingIssues: node.closingIssuesReferences
      .filter((issue) => issue.repository.nameWithOwner.toLowerCase() === repo)
      .map((issue) => ({ number: issue.number, nodeId: issue.id })),
    reviews,
    firstResponse: computeFirstResponse(author, reviews, comments),
  };
}
