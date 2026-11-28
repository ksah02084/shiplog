import type { PersonNarrativeDraft } from '../schemas/person-narrative';

/** A narrative as stored in `run_person_narratives.narrative`: the headline may have been dropped. */
export interface ValidatedNarrative {
  headline: { text: string; prs: number[] } | null;
  themes: { title: string; description: string; prs: number[] }[];
  notable: { claim: string; prs: number[] }[];
}

export interface CitationResult {
  /** Null when every claim was dropped: nothing is shown then. */
  narrative: ValidatedNarrative | null;
  claimsTotal: number;
  claimsDropped: number;
}

// What counts as a mention of a PR number: `#N`, `PR N` / `PR #N` and a `/pull/N` link. A `#`
// directly after a letter (`C#7`) is a false positive on purpose: dropping is the safe direction.
const PR_MENTIONS = [/#(\p{Nd}+)/gu, /\bPR\s*#?(\p{Nd}+)/giu, /\/pull\/(\p{Nd}+)/gu];

const isDigit = (cp: number): boolean => /^\p{Nd}$/u.test(String.fromCodePoint(cp));

/** Decimal value of a number written in any script (NFKC maps only the fullwidth forms to ASCII). */
function numberOf(digits: string): number {
  let value = 0;
  for (const char of digits) {
    const cp = char.codePointAt(0) as number;
    // Decimal digits come in runs of ten starting at a zero.
    let zero = cp;
    while (isDigit(zero - 1)) zero -= 1;
    value = value * 10 + ((cp - zero) % 10);
  }
  return value;
}

/** Every PR number the text mentions, after NFKC normalization (fullwidth `＃`, `１２３`). */
function mentionedPrs(text: string): number[] {
  const normalized = text.normalize('NFKC');
  return PR_MENTIONS.flatMap((pattern) =>
    [...normalized.matchAll(pattern)].map((match) => numberOf(match[1] as string)),
  );
}

/** A claim holds when it cites something, only PRs credited to the person, and mentions no other `#N`. */
function isSupported(
  texts: readonly string[],
  prs: readonly number[],
  credited: ReadonlySet<number>,
): boolean {
  if (prs.length === 0 || !prs.every((pr) => credited.has(pr))) return false;
  const cited = new Set(prs);
  return texts.every((text) => mentionedPrs(text).every((n) => cited.has(n)));
}

const unique = (prs: readonly number[]): number[] => [...new Set(prs)];

/**
 * The citation rule (METRICS §8.6), pure. A claim (the headline, a theme or a notable item) is
 * dropped when its `prs` is empty, when any cited number is not a merged PR credited to the person
 * in this run (`credited`), or when its text mentions a PR number (`#N`, `PR N`, `/pull/N`) outside its own `prs`. Counts
 * are returned for storage and the "How is this generated" drawer. When the headline is dropped
 * the narrative keeps its themes; when everything is dropped there is no narrative.
 */
export function validateCitations(
  draft: PersonNarrativeDraft,
  credited: ReadonlySet<number>,
): CitationResult {
  const headline = isSupported([draft.headline.text], draft.headline.prs, credited)
    ? { text: draft.headline.text, prs: unique(draft.headline.prs) }
    : null;
  const themes = draft.themes
    .filter((t) => isSupported([t.title, t.description], t.prs, credited))
    .map((t) => ({ ...t, prs: unique(t.prs) }));
  const notable = draft.notable
    .filter((n) => isSupported([n.claim], n.prs, credited))
    .map((n) => ({ ...n, prs: unique(n.prs) }));

  const claimsTotal = 1 + draft.themes.length + draft.notable.length;
  const kept = (headline ? 1 : 0) + themes.length + notable.length;
  return {
    narrative: kept === 0 ? null : { headline, themes, notable },
    claimsTotal,
    claimsDropped: claimsTotal - kept,
  };
}
