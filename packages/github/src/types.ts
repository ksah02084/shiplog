import type { GithubActor, ReviewState } from '@shiplog/core';

export interface RepoRef {
  owner: string;
  name: string;
}

/** Trailing options of every fetcher and port factory, as in `@shiplog/git`. */
export interface FetchOptions {
  signal: AbortSignal;
}

export interface EtagEntry {
  etag: string;
  lastModified: string | null;
  /** The last 200 response body, as received. */
  body: unknown;
}

/** Persistence for conditional requests (`http_etags`); implemented by the worker. */
export interface EtagCache {
  get(key: string): Promise<EtagEntry | null>;
  set(key: string, entry: EtagEntry): Promise<void>;
}

export interface RepoMeta {
  /** GitHub repository database id (the canonical repo key). */
  id: number;
  nodeId: string;
  owner: string;
  name: string;
  defaultBranch: string;
  isPrivate: boolean;
  isFork: boolean;
  isArchived: boolean;
  description: string | null;
  sizeKb: number;
  primaryLanguage: string | null;
  createdAt: Date;
  pushedAt: Date | null;
}

export interface PrReview {
  ghId: number;
  /** Null for deleted accounts. */
  reviewer: GithubActor | null;
  state: ReviewState;
  submittedAt: Date;
  inlineCommentCount: number;
  /** Trimmed length with quoted lines removed. */
  bodyLength: number;
  isSubstantive: boolean;
}

export interface FirstResponse {
  at: Date;
  actor: GithubActor;
}

export interface LinkedIssue {
  number: number;
  nodeId: string;
}

export interface PrListItem {
  ghId: number;
  nodeId: string;
  number: number;
  title: string;
  /** First 16 KB of the description; LLM input only. */
  bodyExcerpt: string | null;
  state: 'open' | 'closed' | 'merged';
  isDraft: boolean;
  /** Null for deleted accounts. */
  author: GithubActor | null;
  mergedBy: GithubActor | null;
  createdAt: Date;
  updatedAt: Date;
  mergedAt: Date | null;
  closedAt: Date | null;
  mergeCommitSha: string | null;
  baseRef: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** Lowercased. */
  labels: string[];
  /** Same-repository `closingIssuesReferences` only. */
  closingIssues: LinkedIssue[];
  reviews: PrReview[];
  firstResponse: FirstResponse | null;
}

export interface PrFile {
  path: string;
  additions: number;
  deletions: number;
}

export interface PrCommit {
  sha: string;
  /**
   * The git author's GitHub user id: one element, or empty when the author has no account.
   * Co-authors are not included; they come from `Co-authored-by` trailers (METRICS §2.4).
   */
  authorUserIds: number[];
  /** First line of the commit message. */
  messageHeadline: string;
}

export interface PrDetails {
  nodeId: string;
  number: number;
  files: PrFile[];
  commits: PrCommit[];
}

export interface IssueRecord {
  nodeId: string;
  ghId: number;
  number: number;
  title: string;
  state: 'open' | 'closed';
  stateReason: 'completed' | 'not_planned' | 'reopened' | null;
  author: GithubActor | null;
  createdAt: Date;
  closedAt: Date | null;
  updatedAt: Date;
  commentCount: number;
  reactionCount: number;
  participantCount: number;
  /** Lowercased. */
  labels: string[];
}
