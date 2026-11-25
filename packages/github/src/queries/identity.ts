import { z } from 'zod';
import { RATE_LIMIT_FIELDS, RateLimitSchema } from './shared';

/** Maximum items per aliased query; matches the identity port batch size. */
export const IDENTITY_BATCH_SIZE = 50;

const USER_FIELDS = '__typename databaseId login name avatarUrl';

/** Cost: 1 (repository) + 50 commit objects = 51 requests, so 1 point (measured). */
export function buildResolveEmailsQuery(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `$o${i}: GitObjectID!`).join(', ');
  const fields = Array.from(
    { length: count },
    (_, i) => `c${i}: object(oid: $o${i}) {
        ... on Commit { author { user { ${USER_FIELDS} } } }
      }`,
  ).join('\n      ');
  return `query ResolveEmails($owner: String!, $name: String!, ${vars}) {
  ${RATE_LIMIT_FIELDS}
  repository(owner: $owner, name: $name) {
      ${fields}
  }
}`;
}

/** Cost: 50 `user` lookups = 50 requests, so 1 point (measured). */
export function buildLookupLoginsQuery(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `$l${i}: String!`).join(', ');
  const fields = Array.from(
    { length: count },
    (_, i) => `u${i}: user(login: $l${i}) { ${USER_FIELDS} }`,
  ).join('\n  ');
  return `query LookupLogins(${vars}) {
  ${RATE_LIMIT_FIELDS}
  ${fields}
}`;
}
export const IDENTITY_QUERY_COST = 1;

export const IdentityUserSchema = z.object({
  __typename: z.string(),
  databaseId: z.number().int().nullable(),
  login: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});
export type IdentityUser = z.infer<typeof IdentityUserSchema>;

/** One entry per requested commit; `null` when the commit is unknown to GitHub. */
export const ResolveEmailsSchema = z.object({
  rateLimit: RateLimitSchema,
  repository: z
    .record(
      z.string(),
      z
        .object({
          // Absent when `object(oid:)` is not a commit (a tag or tree); null when the commit has no
          // author information.
          author: z.object({ user: IdentityUserSchema.nullable() }).nullable().optional(),
        })
        .nullable(),
    )
    .nullable(),
});

/** Aliases `u0`, `u1`, ... sit at the query root next to `rateLimit`; unknown logins are null. */
export const LookupLoginsSchema = z
  .object({ rateLimit: RateLimitSchema })
  .catchall(IdentityUserSchema.nullable());
