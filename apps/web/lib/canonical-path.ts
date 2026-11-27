/**
 * Rewrites a repository path (`/r/old/name/people?range=6m`) to the canonical name, keeping the
 * rest of the path and the query. Returns null when the path is not under `/r/:owner/:repo`.
 */
export function withCanonicalRepo(
  requested: string,
  canonical: { owner: string; name: string },
): string | null {
  const match = /^\/r\/[^/?#]+\/[^/?#]+(?<rest>[/?#].*)?$/.exec(requested);
  if (!match) return null;
  const rest = match.groups?.rest ?? '';
  return `/r/${encodeURIComponent(canonical.owner)}/${encodeURIComponent(canonical.name)}${rest}`;
}

/**
 * Rewrites the person segment of a profile path (`/r/o/n/people/~42?tab=prs`) to the canonical
 * identity, keeping the query. Returns null when the path is not a person page.
 */
export function withCanonicalPerson(requested: string, identity: string): string | null {
  const match = /^(?<head>\/r\/[^/?#]+\/[^/?#]+\/people\/)[^/?#]+(?<rest>[?#].*)?$/.exec(requested);
  if (!match) return null;
  return `${match.groups?.head ?? ''}${encodeURIComponent(identity)}${match.groups?.rest ?? ''}`;
}
