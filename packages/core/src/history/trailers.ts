export interface CoAuthor {
  name: string;
  email: string;
}

const CO_AUTHOR_RE = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/;

/** Parses the value of a `Co-authored-by:` trailer (`Name <email>`); null when malformed. */
export function parseCoAuthorTrailer(value: string): CoAuthor | null {
  const match = CO_AUTHOR_RE.exec(value.trim());
  if (!match?.[2]) return null;
  return { name: (match[1] ?? '').trim(), email: match[2] };
}

const REVERT_RE = /This reverts commit ([0-9a-f]{7,64})\b/gi;

/** Extracts every reverted sha (short, 40- or 64-hex) from a commit body (METRICS §7.5). */
export function parseReverts(body: string): readonly string[] {
  const shas = [...body.matchAll(REVERT_RE)].map((match) => (match[1] as string).toLowerCase());
  return [...new Set(shas)];
}

const PR_SUFFIX_RE = /\(#(\d+)\)\s*$/;

/** Reads a squash-landing `(#123)` suffix from a subject; null when absent. */
export function parsePrSuffix(subject: string): number | null {
  const match = PR_SUFFIX_RE.exec(subject);
  const number = match?.[1] ? Number(match[1]) : null;
  return number !== null && Number.isSafeInteger(number) ? number : null;
}
