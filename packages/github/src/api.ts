import type { z } from 'zod';

export interface GraphqlOptions {
  signal?: AbortSignal;
  /** Estimated point cost, checked against the budget before the call (see each query document). */
  estimatedCost?: number;
}

export interface RestOptions {
  /** Enables conditional requests; the key is `<METHOD> <path>`, lowercased. */
  etagKey?: string;
  signal?: AbortSignal;
}

/** The seam every GitHub fetcher talks to; tests use `createFakeGithubApi`. */
export interface GithubApi {
  graphql<T>(
    query: string,
    vars: Record<string, unknown>,
    schema: z.ZodType<T>,
    opts?: GraphqlOptions,
  ): Promise<T>;
  rest<T>(
    route: string,
    params: Record<string, unknown>,
    schema: z.ZodType<T>,
    opts?: RestOptions,
  ): Promise<{ data: T; notModified: boolean }>;
}
