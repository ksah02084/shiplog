import { parsePrSuffix } from '../history';

/** Internal `people.id`. */
export type PersonId = number;

/** A person's weight in one commit: `1/n` over the `n` distinct credited persons. */
export interface CreditShare {
  personId: PersonId;
  share: number;
}

/** The credited persons of a merged PR, as used for its squash-landing commit. */
export interface PrCreditSet {
  prNumber: number;
  persons: readonly PersonId[];
}

/** What credit needs to know about a commit. */
export interface CreditedCommit {
  sha: string;
  subject: string;
  /** Persons of the git author and of the `Co-authored-by` trailers, possibly repeated. */
  authors: readonly PersonId[];
}

const byId = (a: PersonId, b: PersonId): number => a - b;

/**
 * Splits a commit's credit (METRICS §2.4). A squash-landing commit (the sha is a PR's
 * `merge_commit_sha` and the subject ends with `(#N)` for that PR) is credited to the PR's
 * credited set instead of its git author, so the merger is never credited. Otherwise the credited
 * persons are the git author and the distinct trailer co-authors. Each of the `n` distinct persons
 * gets `1/n` of the lines (shares sum to 1), and full credit for participation metrics. Returns
 * the shares ordered by person id; empty when nobody can be credited.
 */
export function computeCredits(
  commit: CreditedCommit,
  prByLandingSha: ReadonlyMap<string, PrCreditSet>,
): CreditShare[] {
  const pr = prByLandingSha.get(commit.sha);
  const isSquashLanding =
    pr !== undefined && pr.persons.length > 0 && parsePrSuffix(commit.subject) === pr.prNumber;
  const persons = [...new Set(isSquashLanding ? pr.persons : commit.authors)].sort(byId);
  return persons.map((personId) => ({ personId, share: 1 / persons.length }));
}

export interface PrCreditInput {
  authorPersonId: PersonId | null;
  /** Persons whose GitHub accounts authored one of the PR's commits (`pr_commits.author_user_ids`). */
  commitAuthorPersonIds: readonly PersonId[];
  /** Persons named by `Co-authored-by` trailers on the PR's commits and its landing commit. */
  trailerPersonIds: readonly PersonId[];
}

export interface PrCredit {
  personId: PersonId;
  role: 'author' | 'coauthor';
}

/**
 * The credited set of a merged PR (METRICS §2.4): the PR author (role `author`) plus every other
 * commit author and trailer co-author (role `coauthor`), each once. The merger is never credited.
 * Ordered by person id.
 */
export function computePrCredits(input: PrCreditInput): PrCredit[] {
  const others = new Set([...input.commitAuthorPersonIds, ...input.trailerPersonIds]);
  if (input.authorPersonId !== null) others.delete(input.authorPersonId);
  const credits: PrCredit[] = [...others].map((personId) => ({ personId, role: 'coauthor' }));
  if (input.authorPersonId !== null) {
    credits.push({ personId: input.authorPersonId, role: 'author' });
  }
  return credits.sort((a, b) => a.personId - b.personId);
}
