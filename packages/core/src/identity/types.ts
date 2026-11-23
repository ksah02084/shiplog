import type { GithubActor } from '../types';

/** Evidence behind an alias, mirroring the `alias_source` enum (DATA_MODEL §1). */
export type AliasSource =
  | 'noreply'
  | 'noreply_legacy'
  | 'mailmap'
  | 'api'
  | 'email_cache'
  | 'unresolved';

export type PersonKind = 'user' | 'bot' | 'unlinked';

/** A git name and how many commits used it for one email. */
export interface NameCount {
  name: string;
  count: number;
}

/**
 * One distinct (normalized) email seen in history as git author or `Co-authored-by` identity.
 * Raw emails exist only in worker memory (ADR 0011).
 */
export interface RawAlias {
  email: string;
  /** The git name used most often for this email; see `names` for the full counts. */
  name: string;
  /** Per-name commit counts for this email. Names are sanitized with `sanitizeGitName`. */
  names: NameCount[];
  /** Most recent commit that credits this email, as author or co-author. */
  sampleSha: string;
  /**
   * Most recent commit where this email is the git author, or null for co-author-only emails.
   * Only such commits identify the account behind the email, so only aliases with one are sent
   * to `resolveEmails`.
   */
  authoredSampleSha: string | null;
  commitCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

/**
 * Looks up the GitHub account behind each sample commit. The account of a sample is the git
 * author of `sampleSha` (the first node of `Commit.authors`), never a co-author. Keys are the
 * requested `groupKey`s. An explicit `null` means no account was found; a missing key means the
 * lookup did not run, and the email is left unchecked (retried on the next run).
 */
export type ResolveEmailsFn = (
  samples: { groupKey: string; sampleSha: string }[],
) => Promise<Map<string, GithubActor | null>>;

/**
 * Looks up GitHub accounts by login (lowercase). Keys are the requested logins. An explicit
 * `null` means not found; a missing key means the lookup did not run and the email is left
 * unchecked.
 */
export type LookupLoginsFn = (logins: string[]) => Promise<Map<string, GithubActor | null>>;

export interface IdentityPorts {
  resolveEmails: ResolveEmailsFn;
  lookupLogins: LookupLoginsFn;
}

/** A person to upsert. Contains no raw emails; `key` links aliases to people within one result. */
export interface PersonDraft {
  /** `gh:<githubUserId>` for linked people, `unlinked:<unlinkedKey>` otherwise. */
  key: string;
  kind: PersonKind;
  githubUserId: number | null;
  /** Login confirmed by the GitHub API this run; never read from an email address. */
  login: string | null;
  /** True when a GitHub actor was seen this run, so `kind` is authoritative. */
  kindConfirmed: boolean;
  displayName: string;
  /** True when `displayName` is the GitHub profile name or login rather than a git name. */
  displayNameFromGithub: boolean;
  avatarUrl: string | null;
  /** HMAC of the canonical email; set for unlinked people and unlinked bots only. */
  unlinkedKey: string | null;
  /**
   * Linked people only: the HMACs of every email (and identity group) this person now owns. An
   * unlinked person stored earlier under one of these keys was the same human before an account
   * was found, so the writer promotes or merges it (ROADMAP Task 16). Sorted, unique, and empty
   * for unlinked people and for actors that come straight from GitHub.
   */
  absorbsUnlinkedKeys: string[];
}

/** A `person_aliases` row to upsert (repo id is added at write time). */
export interface AliasDraft {
  emailHmac: string;
  personKey: string;
  /** HMAC of the mailmap-canonical email. */
  groupKey: string;
  source: AliasSource;
  displayName: string;
  commitCount: number;
  sampleCommitSha: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

/** An `email_resolutions` cache row to upsert; expiry is applied at write time. */
export interface ResolutionDraft {
  emailHmac: string;
  githubUserId: number | null;
  status: 'resolved' | 'not_found';
  source: AliasSource;
}

/** Output of identity resolution. Emails appear only as HMACs. */
export interface IdentityResolution {
  people: PersonDraft[];
  aliases: AliasDraft[];
  resolutions: ResolutionDraft[];
}
