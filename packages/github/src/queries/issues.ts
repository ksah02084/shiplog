import { z } from 'zod';
import {
  ACTOR_FIELDS,
  ActorSchema,
  DateSchema,
  nodesOf,
  RATE_LIMIT_FIELDS,
  RateLimitSchema,
} from './shared';

export const ISSUES_BATCH_SIZE = 50;

/*
 * Cost per batch of 50: 1 (nodes) + 50 x labels = 51 connection requests, so 1 point (confirmed
 * with `rateLimit(dryRun: true)`; `totalCount`-only fields are free).
 */
export const ISSUES_QUERY = `query Issues($ids: [ID!]!) {
  ${RATE_LIMIT_FIELDS}
  nodes(ids: $ids) {
    ... on Issue {
      id databaseId number title state stateReason
      createdAt closedAt updatedAt
      author { ${ACTOR_FIELDS} }
      labels(first: 100) { nodes { name } }
      comments { totalCount }
      reactions { totalCount }
      participants { totalCount }
    }
  }
}`;
export const ISSUES_COST = 1;

export const IssueNodeSchema = z.object({
  id: z.string(),
  databaseId: z.number().int(),
  number: z.number().int(),
  title: z.string(),
  state: z.enum(['OPEN', 'CLOSED']),
  // `DUPLICATE` and future reasons are accepted here and normalized when mapping.
  stateReason: z.string().nullable(),
  createdAt: DateSchema,
  closedAt: DateSchema.nullable(),
  updatedAt: DateSchema,
  author: ActorSchema.nullable(),
  labels: nodesOf(z.object({ name: z.string() })),
  comments: z.object({ totalCount: z.number().int() }),
  reactions: z.object({ totalCount: z.number().int() }),
  participants: z.object({ totalCount: z.number().int() }),
});
export type IssueNode = z.infer<typeof IssueNodeSchema>;

export const IssuesSchema = z.object({
  rateLimit: RateLimitSchema,
  nodes: z.array(IssueNodeSchema.nullable()),
});
