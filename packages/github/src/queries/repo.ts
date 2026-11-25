import { z } from 'zod';
import { DateSchema } from './shared';

export const REPO_ROUTE = 'GET /repos/{owner}/{repo}';

/** The fields of `GET /repos/{owner}/{repo}` that ShipLog uses. */
export const RepoResponseSchema = z.object({
  id: z.number().int(),
  node_id: z.string(),
  name: z.string(),
  owner: z.object({ login: z.string() }),
  default_branch: z.string(),
  private: z.boolean(),
  fork: z.boolean(),
  archived: z.boolean(),
  description: z.string().nullable(),
  size: z.number().int(),
  language: z.string().nullable(),
  created_at: DateSchema,
  pushed_at: DateSchema.nullable(),
});
export type RepoResponse = z.infer<typeof RepoResponseSchema>;
