import { decodeSegment } from './view-params';

// What a requested path (as `proxy.ts` hands it to layouts) says about an area or PR address.
// Pure, so the parsing is unit-tested.

const AREA_ADDRESS = /^\/r\/[^/?#]+\/[^/?#]+\/areas(?<rest>(?:\/[^/?#]*)*)(?:[?#].*)?$/;
const PR_ADDRESS = /^\/r\/[^/?#]+\/[^/?#]+\/prs\/(?<number>[^/?#]+)\/?(?:[?#].*)?$/;

/**
 * The directory a requested area address names (`''` for the root), percent-decoded once per
 * segment, or null when the address is not an area page.
 */
export function areaPathOf(requested: string | null): string | null {
  const rest = requested ? AREA_ADDRESS.exec(requested)?.groups?.rest : undefined;
  if (rest === undefined) return null;
  return rest.replace(/\/+$/, '').split('/').slice(1).map(decodeSegment).join('/');
}

/** The PR number text of a requested pull request address (still encoded), or null. */
export function prNumberOf(requested: string | null): string | null {
  const text = requested ? PR_ADDRESS.exec(requested)?.groups?.number : undefined;
  return text === undefined ? null : decodeSegment(text);
}

const AREA_HEAD = /^(?<head>\/r\/[^/?#]+\/[^/?#]+\/areas)(?:[/?#]|$)/;

/**
 * The pathname of an area address in its one canonical form: every segment of the directory
 * percent-encoded exactly once, so `apps%2Fweb` and lower-case escapes become `apps/web` and the
 * upper-case form. The owner and repository stay as requested (the layout canonicalizes those
 * itself). Null when the address is not an area page.
 */
export function canonicalAreaPathname(requested: string | null): string | null {
  const head = requested ? AREA_HEAD.exec(requested)?.groups?.head : undefined;
  const path = areaPathOf(requested);
  if (head === undefined || path === null) return null;
  const encoded = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return encoded === '' ? head : `${head}/${encoded}`;
}

/** The pathname of a requested address, without its query or fragment. */
export function pathnameOf(requested: string): string {
  return requested.split(/[?#]/, 1)[0] ?? requested;
}

/** The query string of a requested address (`?a=b`), or an empty string. */
export function queryOf(requested: string): string {
  const start = requested.indexOf('?');
  if (start === -1) return '';
  const end = requested.indexOf('#', start);
  return end === -1 ? requested.slice(start) : requested.slice(start, end);
}
