import {
  AppError,
  batched,
  type GithubActor,
  type LookupLoginsFn,
  type ResolveEmailsFn,
} from '@shiplog/core';
import type { GithubApi } from './api';
import { mapActor } from './map/actor';
import {
  buildLookupLoginsQuery,
  buildResolveEmailsQuery,
  IDENTITY_BATCH_SIZE,
  IDENTITY_QUERY_COST,
  LookupLoginsSchema,
  ResolveEmailsSchema,
} from './queries/identity';
import type { FetchOptions, RepoRef } from './types';

const BOT_LOGIN_RE = /\[bot\]$/i;
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;

/**
 * Implements `ResolveEmailsFn` for a repository: the account of each sample is the git author of
 * `sampleSha` (`Commit.author`), never a co-author. Results per group key:
 * - an actor when the author has a GitHub account;
 * - `null` when the author is known to have none (no linked user, or no author information);
 * - no entry when the commit is unknown to GitHub, so the email stays unchecked.
 * Queries hold 50 samples each.
 */
export function createResolveEmails(
  api: GithubApi,
  repo: RepoRef,
  opts: FetchOptions,
): ResolveEmailsFn {
  return async (samples) => {
    const result = new Map<string, GithubActor | null>();
    const valid = samples.filter((sample) => SHA_RE.test(sample.sampleSha));
    for await (const batch of batched(valid, IDENTITY_BATCH_SIZE)) {
      const vars: Record<string, unknown> = { owner: repo.owner, name: repo.name };
      batch.forEach((sample, i) => {
        vars[`o${i}`] = sample.sampleSha;
      });
      const page = await api.graphql(
        buildResolveEmailsQuery(batch.length),
        vars,
        ResolveEmailsSchema,
        { signal: opts.signal, estimatedCost: IDENTITY_QUERY_COST },
      );
      if (!page.repository) throw new AppError('REPO_NOT_FOUND', 'repository not found on github');
      batch.forEach((sample, i) => {
        const author = page.repository?.[`c${i}`]?.author;
        if (author === undefined) return;
        result.set(sample.groupKey, author?.user ? mapActor(author.user) : null);
      });
    }
    return result;
  };
}

/**
 * Implements `LookupLoginsFn`: `null` for logins that do not exist (or are the deleted-user
 * placeholder). Queries hold 50 logins each.
 *
 * GitHub's `user(login:)` cannot find App bots (`name[bot]`), so those logins return `null`
 * without a query; such bots are recognized by core's name and noreply rules instead.
 */
export function createLookupLogins(api: GithubApi, opts: FetchOptions): LookupLoginsFn {
  return async (logins) => {
    const result = new Map<string, GithubActor | null>();
    const lookable = new Set<string>();
    for (const login of logins) {
      if (BOT_LOGIN_RE.test(login)) result.set(login, null);
      else lookable.add(login);
    }
    for await (const batch of batched(lookable, IDENTITY_BATCH_SIZE)) {
      const vars = Object.fromEntries(batch.map((login, i) => [`l${i}`, login]));
      const page = await api.graphql(
        buildLookupLoginsQuery(batch.length),
        vars,
        LookupLoginsSchema,
        { signal: opts.signal, estimatedCost: IDENTITY_QUERY_COST },
      );
      batch.forEach((login, i) => {
        result.set(login, mapActor(page[`u${i}`] as Parameters<typeof mapActor>[0]));
      });
    }
    return result;
  };
}
