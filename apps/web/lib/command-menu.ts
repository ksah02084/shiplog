import { isRangeParam } from '@shiplog/core/client';
import { SEARCH_QUERY_MAX } from './search-limits';

// Pure helpers of the command menu (UI 6): where the page is, what the input means and which
// static actions apply. The component is a thin shell around these.

export const MIN_QUERY_LENGTH = 2;
export { SEARCH_QUERY_MAX };

/** `#123` or `123`: names a pull request. */
export function isNumberQuery(q: string): boolean {
  return /^#?[0-9]{1,9}$/.test(q.trim());
}

/** Whether a query is worth sending: long enough, or a PR number. */
export function isSearchable(q: string): boolean {
  const trimmed = q.trim();
  return trimmed.length >= MIN_QUERY_LENGTH || isNumberQuery(trimmed);
}

/** The repository a `/r/:owner/:repo/...` pathname is inside, percent-decoded; null elsewhere. */
export function scopeOfPath(pathname: string): { owner: string; name: string } | null {
  const match = /^\/r\/(?<owner>[^/]+)\/(?<name>[^/]+)(?:\/|$)/.exec(pathname);
  const owner = match?.groups?.owner;
  const name = match?.groups?.name;
  if (owner === undefined || name === undefined) return null;
  try {
    return { owner: decodeURIComponent(owner), name: decodeURIComponent(name) };
  } catch {
    return null;
  }
}

/** The page's `range` query value when it is valid, otherwise `all`. */
export function rangeOfQuery(search: string): string {
  const value = new URLSearchParams(search).get('range');
  return value !== null && isRangeParam(value) ? value : 'all';
}

export type StaticActionId = 'theme' | 'copy-link' | 'methodology' | 'dashboard' | 'people';

export interface StaticAction {
  id: StaticActionId;
  label: string;
}

/** The actions listed whatever the query: a few everywhere, two more inside a repository. */
export function staticActions(scope: { owner: string; name: string } | null): StaticAction[] {
  return [
    ...(scope
      ? ([
          { id: 'dashboard', label: 'Repository dashboard' },
          { id: 'people', label: 'All people' },
        ] satisfies StaticAction[])
      : []),
    { id: 'theme', label: 'Toggle theme' },
    { id: 'copy-link', label: 'Copy link' },
    { id: 'methodology', label: 'Go to methodology' },
  ];
}

/** The actions whose label contains the query (all of them for an empty query). */
export function matchActions(actions: readonly StaticAction[], q: string): StaticAction[] {
  const needle = q.trim().toLowerCase();
  return needle === ''
    ? [...actions]
    : actions.filter((action) => action.label.toLowerCase().includes(needle));
}

/** Whether a key event opens the menu: Cmd+K or Ctrl+K, with no other modifier. */
export function isOpenShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  return (
    event.key.toLowerCase() === 'k' &&
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey
  );
}
