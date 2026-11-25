import { AppError } from '@shiplog/core';
import type { z } from 'zod';
import type { GithubApi } from '../api';
import { badResponse } from '../map-error';

/** An account as the fake serves it. `type` defaults to `User`. */
export interface FakeUser {
  id: number;
  login: string;
  name?: string | null;
  avatarUrl?: string | null;
  type?: 'User' | 'Bot' | 'Mannequin' | 'Organization';
}

export interface FakeReview {
  id: number;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  submittedAt: string | null;
  body?: string;
  inlineComments?: number;
  author: FakeUser | null;
}

export interface FakeCommit {
  sha: string;
  /** The git author; `null` for an author without a GitHub account. */
  author: FakeUser | null;
  messageHeadline?: string;
}

export interface FakePullRequest {
  nodeId: string;
  id: number;
  number: number;
  title: string;
  body?: string | null;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft?: boolean;
  author: FakeUser | null;
  mergedBy?: FakeUser | null;
  createdAt: string;
  updatedAt: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  mergeCommitSha?: string | null;
  baseRef?: string;
  labels?: string[];
  /** `repo` is `owner/name`, defaulting to the fake repository. */
  closingIssues?: { nodeId: string; number: number; repo?: string }[];
  comments?: { createdAt: string; author: FakeUser | null }[];
  reviews?: FakeReview[];
  files?: { path: string; additions: number; deletions: number }[];
  commits?: FakeCommit[];
}

export interface FakeIssue {
  nodeId: string;
  id: number;
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED';
  stateReason?: string | null;
  createdAt: string;
  closedAt?: string | null;
  updatedAt: string;
  author: FakeUser | null;
  labels?: string[];
  comments?: number;
  reactions?: number;
  participants?: number;
}

export interface FakeRepo {
  id: number;
  nodeId: string;
  owner: string;
  name: string;
  defaultBranch?: string;
  isPrivate?: boolean;
  sizeKb?: number;
  createdAt?: string;
  pushedAt?: string | null;
}

/** Everything the fake serves; JSON-compatible so scenarios can live in fixture files. */
export interface FakeGithubData {
  repo: FakeRepo;
  pullRequests?: FakePullRequest[];
  issues?: FakeIssue[];
  /** Commits known to GitHub besides those on pull requests (for email resolution). */
  commits?: FakeCommit[];
  /** Accounts for login lookups, in addition to every author appearing above. */
  users?: FakeUser[];
}

export interface FakeCall {
  operation: string;
  vars: Record<string, unknown>;
}

export interface FakeGithubApi extends GithubApi {
  readonly calls: readonly FakeCall[];
  /** Variables of every call of the named operation, in order. */
  callsOf(operation: string): FakeCall[];
}

const FAR_FUTURE = '2100-01-01T00:00:00Z';

const actorJson = (user: FakeUser | null) =>
  user && {
    __typename: user.type ?? 'User',
    login: user.login,
    avatarUrl: user.avatarUrl ?? null,
    databaseId: user.id,
    name: user.name ?? null,
  };

// Cursors are offsets; `first`/`after` behave like GitHub's forward pagination.
function connection<T, R>(items: readonly T[], first: number, after: unknown, map: (item: T) => R) {
  const start = typeof after === 'string' ? Number(after) : 0;
  const end = Math.min(start + first, items.length);
  return {
    pageInfo: {
      hasNextPage: end < items.length,
      endCursor: end < items.length ? String(end) : null,
    },
    nodes: items.slice(start, end).map(map),
  };
}

const plainNodes = <T, R>(items: readonly T[] | undefined, map: (item: T) => R) => ({
  nodes: (items ?? []).map(map),
});

function reviewJson(review: FakeReview) {
  return {
    databaseId: review.id,
    state: review.state,
    submittedAt: review.submittedAt,
    body: review.body ?? '',
    author: actorJson(review.author),
    comments: { totalCount: review.inlineComments ?? 0 },
  };
}

/**
 * An in-memory `GithubApi` that answers the GraphQL operations and the repository route of this
 * package from `data`, paginating like GitHub and validating its own responses with the caller's
 * schema. It records every call so tests can assert batch sizes.
 */
export function createFakeGithubApi(data: FakeGithubData): FakeGithubApi {
  const calls: FakeCall[] = [];
  const pullRequests = data.pullRequests ?? [];
  const repoName = `${data.repo.owner}/${data.repo.name}`;
  const seenEtags = new Set<string>();

  const allCommits = [...(data.commits ?? []), ...pullRequests.flatMap((pr) => pr.commits ?? [])];
  const authors = [
    ...(data.users ?? []),
    ...allCommits.map((commit) => commit.author),
    ...pullRequests.flatMap((pr) => [pr.author, pr.mergedBy ?? null]),
  ].filter((user) => user !== null);
  const usersByLogin = new Map(authors.map((user) => [user.login.toLowerCase(), user]));

  const prById = (id: unknown) => pullRequests.find((pr) => pr.nodeId === id) ?? null;
  const isThisRepo = (owner: unknown, name: unknown) =>
    String(owner).toLowerCase() === data.repo.owner.toLowerCase() &&
    String(name).toLowerCase() === data.repo.name.toLowerCase();
  const rateLimit = { cost: 1, remaining: 5000, resetAt: FAR_FUTURE };

  function prNode(pr: FakePullRequest) {
    return {
      id: pr.nodeId,
      databaseId: pr.id,
      number: pr.number,
      title: pr.title,
      body: pr.body ?? null,
      state: pr.state,
      isDraft: pr.isDraft ?? false,
      author: actorJson(pr.author),
      mergedBy: actorJson(pr.mergedBy ?? null),
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      mergedAt: pr.mergedAt ?? null,
      closedAt: pr.closedAt ?? null,
      mergeCommit: pr.mergeCommitSha ? { oid: pr.mergeCommitSha } : null,
      baseRefName: pr.baseRef ?? data.repo.defaultBranch ?? 'main',
      additions: 0,
      deletions: 0,
      changedFiles: pr.files?.length ?? 0,
      labels: plainNodes(pr.labels, (name) => ({ name })),
      closingIssuesReferences: plainNodes(pr.closingIssues, (issue) => ({
        id: issue.nodeId,
        number: issue.number,
        repository: { nameWithOwner: issue.repo ?? repoName },
      })),
      comments: connection(pr.comments ?? [], 50, null, commentJson),
      reviews: connection(pr.reviews ?? [], 50, null, reviewJson),
    };
  }

  const fileJson = (file: { path: string; additions: number; deletions: number }) => file;
  const commitJson = (commit: FakeCommit) => ({
    commit: {
      oid: commit.sha,
      messageHeadline: commit.messageHeadline ?? `commit ${commit.sha.slice(0, 7)}`,
      author: { user: commit.author && { databaseId: commit.author.id } },
    },
  });

  const commentJson = (comment: { createdAt: string; author: FakeUser | null }) => ({
    createdAt: comment.createdAt,
    author: actorJson(comment.author),
  });

  function answer(operation: string, vars: Record<string, unknown>): unknown {
    const first = typeof vars.first === 'number' ? vars.first : 0;
    switch (operation) {
      case 'PullRequestsPage': {
        if (!isThisRepo(vars.owner, vars.name)) return { rateLimit, repository: null };
        const sorted = [...pullRequests].sort(
          (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number,
        );
        return {
          rateLimit,
          repository: {
            nameWithOwner: repoName,
            pullRequests: connection(sorted, first, vars.after, prNode),
          },
        };
      }
      case 'PullRequestReviewsPage': {
        const pr = prById(vars.id);
        return {
          rateLimit,
          node: pr && { reviews: connection(pr.reviews ?? [], 50, vars.after, reviewJson) },
        };
      }
      case 'PullRequestCommentsPage': {
        const pr = prById(vars.id);
        return {
          rateLimit,
          node: pr && { comments: connection(pr.comments ?? [], 50, vars.after, commentJson) },
        };
      }
      case 'PrDetails':
        return {
          rateLimit,
          nodes: (vars.ids as string[]).map((id) => {
            const pr = prById(id);
            return (
              pr && {
                id: pr.nodeId,
                number: pr.number,
                files: connection(pr.files ?? [], 100, null, fileJson),
                commits: connection(pr.commits ?? [], 100, null, commitJson),
              }
            );
          }),
        };
      case 'PrFilesPage': {
        const pr = prById(vars.id);
        return {
          rateLimit,
          node: pr && { files: connection(pr.files ?? [], 100, vars.filesAfter, fileJson) },
        };
      }
      case 'PrCommitsPage': {
        const pr = prById(vars.id);
        return {
          rateLimit,
          node: pr && { commits: connection(pr.commits ?? [], 100, vars.commitsAfter, commitJson) },
        };
      }
      case 'Issues':
        return {
          rateLimit,
          nodes: (vars.ids as string[]).map((id) => {
            const issue = data.issues?.find((candidate) => candidate.nodeId === id) ?? null;
            return (
              issue && {
                id: issue.nodeId,
                databaseId: issue.id,
                number: issue.number,
                title: issue.title,
                state: issue.state,
                stateReason: issue.stateReason ?? null,
                createdAt: issue.createdAt,
                closedAt: issue.closedAt ?? null,
                updatedAt: issue.updatedAt,
                author: actorJson(issue.author),
                labels: plainNodes(issue.labels, (name) => ({ name })),
                comments: { totalCount: issue.comments ?? 0 },
                reactions: { totalCount: issue.reactions ?? 0 },
                participants: { totalCount: issue.participants ?? 1 },
              }
            );
          }),
        };
      case 'ResolveEmails': {
        const commits = Object.fromEntries(
          Object.entries(vars)
            .filter(([key]) => /^o\d+$/.test(key))
            .map(([key, sha]) => {
              const commit = allCommits.find((candidate) => candidate.sha === sha) ?? null;
              return [`c${key.slice(1)}`, commit && { author: { user: actorJson(commit.author) } }];
            }),
        );
        return { rateLimit, repository: isThisRepo(vars.owner, vars.name) ? commits : null };
      }
      case 'LookupLogins': {
        const users = Object.fromEntries(
          Object.entries(vars)
            .filter(([key]) => /^l\d+$/.test(key))
            .map(([key, login]) => [
              `u${key.slice(1)}`,
              actorJson(usersByLogin.get(String(login).toLowerCase()) ?? null),
            ]),
        );
        return { rateLimit, ...users };
      }
      default:
        throw new AppError('INTERNAL', `fake github does not implement ${operation}`);
    }
  }

  return {
    calls,
    callsOf: (operation) => calls.filter((call) => call.operation === operation),
    async graphql(query, vars, schema) {
      const operation = /^\s*query\s+(\w+)/.exec(query)?.[1] ?? 'unknown';
      calls.push({ operation, vars });
      const parsed = (schema as z.ZodType).safeParse(answer(operation, vars));
      if (!parsed.success) throw badResponse(`fake ${operation}`, parsed.error);
      return parsed.data as never;
    },
    async rest(route, params, schema, opts) {
      calls.push({ operation: route, vars: params });
      const { repo } = data;
      if (route !== 'GET /repos/{owner}/{repo}' || !isThisRepo(params.owner, params.repo)) {
        throw new AppError('GITHUB_NOT_FOUND', 'fake github: no such route or repository');
      }
      const parsed = (schema as z.ZodType).safeParse({
        id: repo.id,
        node_id: repo.nodeId,
        name: repo.name,
        owner: { login: repo.owner },
        default_branch: repo.defaultBranch ?? 'main',
        private: repo.isPrivate ?? false,
        fork: false,
        archived: false,
        description: null,
        size: repo.sizeKb ?? 100,
        language: null,
        created_at: repo.createdAt ?? '2020-01-01T00:00:00Z',
        pushed_at: repo.pushedAt ?? null,
      });
      if (!parsed.success) throw badResponse(`fake ${route}`, parsed.error);
      // Like a conditional request: asking again for the same key reports "not modified".
      const notModified = opts?.etagKey !== undefined && seenEtags.has(opts.etagKey);
      if (opts?.etagKey) seenEtags.add(opts.etagKey);
      return { data: parsed.data as never, notModified };
    },
  };
}
