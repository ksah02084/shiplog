import { z } from 'zod';
import {
  ACTOR_FIELDS,
  ActorSchema,
  DateSchema,
  nodesOf,
  pagedNodesOf,
  RATE_LIMIT_FIELDS,
  RateLimitSchema,
} from './shared';

export const PR_PAGE_SIZE = 25;
export const REVIEWS_PAGE_SIZE = 50;
export const COMMENTS_PAGE_SIZE = 50;

const COMMENT_FIELDS = `createdAt author { ${ACTOR_FIELDS} }`;

const REVIEW_FIELDS = `databaseId state submittedAt body
            author { ${ACTOR_FIELDS} }
            comments { totalCount }`;

/*
 * Cost per page: 1 (pullRequests) + 25 x (labels, closingIssuesReferences, comments, reviews) = 101
 * connection requests, so 1 point (confirmed with `rateLimit(dryRun: true)`: `totalCount`-only
 * fields such as a review's `comments` are free).
 */
export const PULL_REQUESTS_PAGE_QUERY = `query PullRequestsPage($owner: String!, $name: String!, $first: Int!, $after: String) {
  ${RATE_LIMIT_FIELDS}
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequests(first: $first, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id databaseId number title body state isDraft
        author { ${ACTOR_FIELDS} }
        mergedBy { ${ACTOR_FIELDS} }
        createdAt updatedAt mergedAt closedAt
        mergeCommit { oid }
        baseRefName additions deletions changedFiles
        labels(first: 100) { nodes { name } }
        closingIssuesReferences(first: 50) { nodes { id number repository { nameWithOwner } } }
        comments(first: ${COMMENTS_PAGE_SIZE}) {
          pageInfo { hasNextPage endCursor }
          nodes { ${COMMENT_FIELDS} }
        }
        reviews(first: ${REVIEWS_PAGE_SIZE}) {
          pageInfo { hasNextPage endCursor }
          nodes {
            ${REVIEW_FIELDS}
          }
        }
      }
    }
  }
}`;
export const PULL_REQUESTS_PAGE_COST = 1;

/** Cost: 1 (node) + 1 (reviews) = 2 connection requests, so 1 point. */
export const PR_REVIEWS_PAGE_QUERY = `query PullRequestReviewsPage($id: ID!, $after: String) {
  ${RATE_LIMIT_FIELDS}
  node(id: $id) {
    ... on PullRequest {
      reviews(first: ${REVIEWS_PAGE_SIZE}, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          ${REVIEW_FIELDS}
        }
      }
    }
  }
}`;
export const PR_REVIEWS_PAGE_COST = 1;

/** Cost: 1 (node) + 1 (comments) = 2 connection requests, so 1 point. */
export const PR_COMMENTS_PAGE_QUERY = `query PullRequestCommentsPage($id: ID!, $after: String) {
  ${RATE_LIMIT_FIELDS}
  node(id: $id) {
    ... on PullRequest {
      comments(first: ${COMMENTS_PAGE_SIZE}, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { ${COMMENT_FIELDS} }
      }
    }
  }
}`;
export const PR_COMMENTS_PAGE_COST = 1;

export const ReviewNodeSchema = z.object({
  databaseId: z.number().int(),
  state: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING']),
  submittedAt: DateSchema.nullable(),
  body: z.string(),
  author: ActorSchema.nullable(),
  comments: z.object({ totalCount: z.number().int() }),
});
export type ReviewNode = z.infer<typeof ReviewNodeSchema>;

const CommentNodeSchema = z.object({ createdAt: DateSchema, author: ActorSchema.nullable() });

export const PullRequestNodeSchema = z.object({
  id: z.string(),
  databaseId: z.number().int(),
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  author: ActorSchema.nullable(),
  mergedBy: ActorSchema.nullable(),
  createdAt: DateSchema,
  updatedAt: DateSchema,
  mergedAt: DateSchema.nullable(),
  closedAt: DateSchema.nullable(),
  mergeCommit: z.object({ oid: z.string() }).nullable(),
  baseRefName: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  changedFiles: z.number().int(),
  labels: nodesOf(z.object({ name: z.string() })),
  closingIssuesReferences: nodesOf(
    z.object({
      id: z.string(),
      number: z.number().int(),
      repository: z.object({ nameWithOwner: z.string() }),
    }),
  ),
  comments: pagedNodesOf(CommentNodeSchema),
  reviews: pagedNodesOf(ReviewNodeSchema),
});
export type PullRequestNode = z.infer<typeof PullRequestNodeSchema>;

export const PullRequestsPageSchema = z.object({
  rateLimit: RateLimitSchema,
  repository: z
    .object({
      nameWithOwner: z.string(),
      pullRequests: pagedNodesOf(PullRequestNodeSchema),
    })
    .nullable(),
});
export type PullRequestsPage = z.infer<typeof PullRequestsPageSchema>;

export const PrReviewsPageSchema = z.object({
  rateLimit: RateLimitSchema,
  node: z.object({ reviews: pagedNodesOf(ReviewNodeSchema) }).nullable(),
});
export type PrReviewsPage = z.infer<typeof PrReviewsPageSchema>;

export const PrCommentsPageSchema = z.object({
  rateLimit: RateLimitSchema,
  node: z.object({ comments: pagedNodesOf(CommentNodeSchema) }).nullable(),
});
