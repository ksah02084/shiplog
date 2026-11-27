// The repository a request path belongs to, for the proxy: the pages of a repository
// (`/r/:owner/:repo[/...]`, including its image) and the proof card (`/u/:login/r/:owner/:repo`).
// Pure, so it is unit-tested; the proxy asks the database about the result.

const REPO_PATHS = [
  /^\/r\/(?<owner>[^/?#]+)\/(?<name>[^/?#]+)(?:[/?#]|$)/,
  /^\/u\/[^/?#]+\/r\/(?<owner>[^/?#]+)\/(?<name>[^/?#]+)(?:[/?#]|$)/,
];

/** The percent-decoded `owner` and `name` a path is under, or null. */
export function repoOfPath(pathname: string): { owner: string; name: string } | null {
  for (const pattern of REPO_PATHS) {
    const groups = pattern.exec(pathname)?.groups;
    if (groups?.owner && groups.name) {
      try {
        return { owner: decodeURIComponent(groups.owner), name: decodeURIComponent(groups.name) };
      } catch {
        return null;
      }
    }
  }
  return null;
}
