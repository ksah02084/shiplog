import { type AreaViewInput, areaViewQuery } from './area-params';
import { type PersonViewInput, personViewQuery } from './person-params';

// The only place route strings are built (CONVENTIONS 10). Components pass the current `range`
// so links keep the user's date range; `all` is the default and is left out of the URL.

const DEFAULT_RANGE = 'all';

interface ViewOptions {
  range?: string | undefined;
}

/** View state of a sortable list page; defaults are left out of the URL (see `listQuery`). */
interface ListViewOptions extends ViewOptions {
  /** Weekly activity metric of the dashboard (`prs` is the default). */
  metric?: string | undefined;
  sort?: string | undefined;
  dir?: string | undefined;
}

function withQuery(path: string, params: Record<string, string | undefined>): string {
  const query = Object.entries(params)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== '')
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return query ? `${path}?${query}` : path;
}

function rangeParam({ range }: ViewOptions): Record<string, string | undefined> {
  return { range: range === DEFAULT_RANGE ? undefined : range };
}

function listParams(view: ListViewOptions): Record<string, string | undefined> {
  return {
    ...rangeParam(view),
    metric: view.metric === 'prs' ? undefined : view.metric,
    sort: view.sort,
    dir: view.dir,
  };
}

const segment = encodeURIComponent;

export function repoPath(owner: string, name: string, view: ListViewOptions = {}): string {
  return withQuery(`/r/${segment(owner)}/${segment(name)}`, listParams(view));
}

/** Progress page of a run; `runId` is optional (the page falls back to the latest run). */
export function analyzingPath(owner: string, name: string, runId?: string): string {
  return withQuery(`/r/${segment(owner)}/${segment(name)}/analyzing`, { run: runId });
}

export function peoplePath(owner: string, name: string, view: ListViewOptions = {}): string {
  return withQuery(`/r/${segment(owner)}/${segment(name)}/people`, listParams(view));
}

/**
 * `login` is a GitHub login, or `~<personId>` for an unlinked identity. The view (`range`, `tab`,
 * and `metric` or `sort` and `dir`) is written in its canonical form: defaults and parameters that
 * do not apply to the tab are left out, so a link never redirects.
 */
export function personPath(
  owner: string,
  name: string,
  login: string,
  view: PersonViewInput = {},
): string {
  return `/r/${segment(owner)}/${segment(name)}/people/${segment(login)}${personViewQuery(view)}`;
}

/**
 * `path` is the directory path inside the repository, without leading or trailing slash; the empty
 * path is the root, `/areas`. Every segment is percent-encoded, so spaces, `#`, `%`, non-ASCII
 * letters and backslashes survive the round trip. The view is written in its canonical form
 * (`areaViewQuery`), so a link never redirects.
 */
export function areaPath(
  owner: string,
  name: string,
  path: string,
  view: AreaViewInput = {},
): string {
  const encoded = path.split('/').filter(Boolean).map(segment).join('/');
  const base = `/r/${segment(owner)}/${segment(name)}/areas`;
  return `${encoded === '' ? base : `${base}/${encoded}`}${areaViewQuery(view)}`;
}

export function prPath(owner: string, name: string, number: number): string {
  return `/r/${segment(owner)}/${segment(name)}/prs/${number}`;
}

/**
 * The cross-repository profile of a linked GitHub user (UI 4.8). `login` is the GitHub login, or
 * `~<personId>` for a user whose login another account took over. Only `range` applies.
 */
export function profilePath(login: string, view: ViewOptions = {}): string {
  return withQuery(`/u/${segment(login)}`, rangeParam(view));
}

export function proofCardPath(login: string, owner: string, name: string): string {
  return `/u/${segment(login)}/r/${segment(owner)}/${segment(name)}`;
}

/** The generated image (1200 x 630) of a page that has one: append to its own path. */
export const OG_IMAGE_SEGMENT = '/opengraph-image';

/** The methodology page, optionally at a METRICS anchor such as `#commits`. */
export function methodologyPath(anchor?: string): string {
  return anchor ? `/methodology${anchor.startsWith('#') ? anchor : `#${anchor}`}` : '/methodology';
}

/** The repository on GitHub, for external links. */
export function githubRepoUrl(owner: string, name: string): string {
  return `https://github.com/${segment(owner)}/${segment(name)}`;
}
