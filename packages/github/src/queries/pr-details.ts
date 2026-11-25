import { z } from 'zod';
import { pagedNodesOf, RATE_LIMIT_FIELDS, RateLimitSchema } from './shared';

export const PR_DETAILS_BATCH_SIZE = 20;
export const FILES_PAGE_SIZE = 100;
export const COMMITS_PAGE_SIZE = 100;

// The batch query reads the first page; the `node(id)` page queries add a cursor.
const filesFields = (after: string) => `files(first: ${FILES_PAGE_SIZE}${after}) {
          pageInfo { hasNextPage endCursor }
          nodes { path additions deletions }
        }`;

// `author` is the git author, a plain field rather than the `authors` connection, which would
// cost one connection request per commit. Co-authors come from trailers on the landing commit.
// Only the account id is selected: emails never leave GitHub (DATA_MODEL: no raw emails).
const commitsFields = (after: string) => `commits(first: ${COMMITS_PAGE_SIZE}${after}) {
          pageInfo { hasNextPage endCursor }
          nodes { commit { oid messageHeadline author { user { databaseId } } } }
        }`;

const FILES_AFTER = ', after: $filesAfter';
const COMMITS_AFTER = ', after: $commitsAfter';

/*
 * Cost per batch of 20 PRs: 1 (nodes) + 20 x (files, commits) = 41 connection requests, so 1 point
 * (confirmed with `rateLimit(dryRun: true)`).
 */
export const PR_DETAILS_QUERY = `query PrDetails($ids: [ID!]!) {
  ${RATE_LIMIT_FIELDS}
  nodes(ids: $ids) {
    ... on PullRequest {
      id number
      ${filesFields('')}
      ${commitsFields('')}
    }
  }
}`;
export const PR_DETAILS_COST = 1;

/** Cost: 1 (node) + 1 (files) = 2 connection requests, so 1 point. */
export const PR_FILES_PAGE_QUERY = `query PrFilesPage($id: ID!, $filesAfter: String) {
  ${RATE_LIMIT_FIELDS}
  node(id: $id) {
    ... on PullRequest {
      ${filesFields(FILES_AFTER)}
    }
  }
}`;
export const PR_FILES_PAGE_COST = 1;

/** Cost: 1 (node) + 1 (commits) = 2 connection requests, so 1 point. */
export const PR_COMMITS_PAGE_QUERY = `query PrCommitsPage($id: ID!, $commitsAfter: String) {
  ${RATE_LIMIT_FIELDS}
  node(id: $id) {
    ... on PullRequest {
      ${commitsFields(COMMITS_AFTER)}
    }
  }
}`;
export const PR_COMMITS_PAGE_COST = 1;

const FileNodeSchema = z.object({
  path: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
});

const CommitNodeSchema = z.object({
  commit: z.object({
    oid: z.string(),
    messageHeadline: z.string(),
    // Null when the git author has no GitHub account (or the author is unknown).
    author: z
      .object({ user: z.object({ databaseId: z.number().int().nullable() }).nullable() })
      .nullable(),
  }),
});

export const FilesConnectionSchema = pagedNodesOf(FileNodeSchema);
export const CommitsConnectionSchema = pagedNodesOf(CommitNodeSchema);
export type FilesConnection = z.infer<typeof FilesConnectionSchema>;
export type CommitsConnection = z.infer<typeof CommitsConnectionSchema>;

export const PrDetailsNodeSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  files: FilesConnectionSchema,
  commits: CommitsConnectionSchema,
});
export type PrDetailsNode = z.infer<typeof PrDetailsNodeSchema>;

export const PrDetailsSchema = z.object({
  rateLimit: RateLimitSchema,
  nodes: z.array(PrDetailsNodeSchema.nullable()),
});

export const PrFilesPageSchema = z.object({
  rateLimit: RateLimitSchema,
  node: z.object({ files: FilesConnectionSchema }).nullable(),
});

export const PrCommitsPageSchema = z.object({
  rateLimit: RateLimitSchema,
  node: z.object({ commits: CommitsConnectionSchema }).nullable(),
});
