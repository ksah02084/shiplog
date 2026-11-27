import { decodeSegment } from './view-params';

// The address of a profile page (`/u/:login`) or proof card (`/u/:login/r/:owner/:repo`) as the
// layout's guard sees it: parsed from the path header the proxy sets, so it can answer 404 or 308
// before anything streams. Pure, so the parsing is unit-tested.

export interface ProfileAddress {
  /** The login segment, percent-decoded. */
  slug: string;
  /** The repository of a proof card address; null for the profile itself. */
  repo: { owner: string; name: string } | null;
  /** The query string including the `?`, or an empty string. */
  query: string;
}

const PROFILE_PATH =
  /^\/u\/(?<slug>[^/?#]+)(?:\/r\/(?<owner>[^/?#]+)\/(?<name>[^/?#]+))?\/?(?<query>\?[^#]*)?(?:#.*)?$/;

/** The profile address a requested path (with its query) names, or null when it is not one. */
export function parseProfileAddress(requested: string | null): ProfileAddress | null {
  const groups = requested ? PROFILE_PATH.exec(requested)?.groups : undefined;
  if (!groups?.slug) return null;
  return {
    slug: decodeSegment(groups.slug),
    repo:
      groups.owner && groups.name
        ? { owner: decodeSegment(groups.owner), name: decodeSegment(groups.name) }
        : null,
    query: groups.query ?? '',
  };
}
