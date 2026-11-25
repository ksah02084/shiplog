import { z } from 'zod';

/** ISO-8601 timestamp string to `Date`. */
export const DateSchema = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

/** Requested in every query so the governor sees the budget after each call (ARCHITECTURE §7). */
export const RATE_LIMIT_FIELDS = 'rateLimit { cost remaining resetAt }';

export const RateLimitSchema = z.object({
  cost: z.number(),
  remaining: z.number(),
  resetAt: DateSchema,
});

/**
 * Selection for an `Actor`. `databaseId` is the numeric account id. Bots, mannequins (imported
 * accounts) and organizations are separate types, so each is selected explicitly.
 */
export const ACTOR_FIELDS = `__typename login avatarUrl
          ... on User { databaseId name }
          ... on Bot { databaseId }
          ... on Mannequin { databaseId name }
          ... on Organization { databaseId name }`;

export const ActorSchema = z.object({
  __typename: z.string(),
  login: z.string(),
  avatarUrl: z.string().nullish(),
  databaseId: z.number().int().nullish(),
  name: z.string().nullish(),
});
export type Actor = z.infer<typeof ActorSchema>;

export const PageInfoSchema = z.object({
  hasNextPage: z.boolean(),
  endCursor: z.string().nullable(),
});

/** GraphQL list nodes are nullable by schema; nulls are dropped. */
export function nodesOf<T extends z.ZodType>(item: T) {
  return z
    .object({ nodes: z.array(item.nullable()) })
    .transform((connection) => connection.nodes.filter((node) => node !== null));
}

/** A connection with `pageInfo`, its nulls dropped. */
export function pagedNodesOf<T extends z.ZodType>(item: T) {
  return z
    .object({ pageInfo: PageInfoSchema, nodes: z.array(item.nullable()) })
    .transform((connection) => ({
      pageInfo: connection.pageInfo,
      nodes: connection.nodes.filter((node) => node !== null),
    }));
}
