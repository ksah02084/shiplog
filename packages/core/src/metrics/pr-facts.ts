import type { PrKind } from '../types';
import { computePrCredits, type PersonId, type PrCredit, type PrCreditSet } from './credits';
import { classifyPrKind, type KindSource } from './pr-kind';

/** What the PR stage needs from a stored pull request. */
export interface PrRecord {
  number: number;
  state: 'open' | 'closed' | 'merged';
  title: string;
  labels: readonly string[];
  authorPersonId: PersonId | null;
  mergedAt: Date | null;
  mergeCommitSha: string | null;
}

export interface PrFact {
  number: number;
  kind: PrKind;
  kindSource: KindSource;
  /** Credited set of a merged PR (METRICS §2.4); empty for PRs that are not merged. */
  credits: PrCredit[];
}

export interface PrCreditEvidence {
  commitAuthors: ReadonlyMap<number, readonly PersonId[]>;
  trailers: ReadonlyMap<number, readonly PersonId[]>;
}

/** Kind (METRICS §4.2) and credited set of every PR. */
export function buildPrFacts(prs: readonly PrRecord[], evidence: PrCreditEvidence): PrFact[] {
  return prs.map((pr) => {
    const { kind, source } = classifyPrKind(pr);
    const isMerged = pr.state === 'merged' && pr.mergedAt !== null;
    return {
      number: pr.number,
      kind,
      kindSource: source,
      credits: isMerged
        ? computePrCredits({
            authorPersonId: pr.authorPersonId,
            commitAuthorPersonIds: evidence.commitAuthors.get(pr.number) ?? [],
            trailerPersonIds: evidence.trailers.get(pr.number) ?? [],
          })
        : [],
    };
  });
}

/** Credited sets of merged PRs by the sha of their landing commit, for `computeCredits`. */
export function landingCredits(
  prs: readonly PrRecord[],
  facts: readonly PrFact[],
): Map<string, PrCreditSet> {
  const byNumber = new Map(facts.map((fact) => [fact.number, fact]));
  const landing = new Map<string, PrCreditSet>();
  for (const pr of prs) {
    const fact = byNumber.get(pr.number);
    if (pr.state !== 'merged' || pr.mergeCommitSha === null || !fact) continue;
    landing.set(pr.mergeCommitSha, {
      prNumber: pr.number,
      persons: fact.credits.map((credit) => credit.personId),
    });
  }
  return landing;
}
