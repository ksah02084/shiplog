const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Parses a `.git-blame-ignore-revs` file: one full commit sha per line, `#` starts a comment
 * (METRICS §2.6 rule S1). Lines that are not full shas are ignored, as git would reject them.
 */
export function parseIgnoreRevs(text: string): Set<string> {
  const shas = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const sha = line.replace(/#.*$/, '').trim().toLowerCase();
    if (FULL_SHA_RE.test(sha)) shas.add(sha);
  }
  return shas;
}
