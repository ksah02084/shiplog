'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import {
  BookOpen,
  Folder,
  GitPullRequest,
  LayoutDashboard,
  Link2,
  Search,
  SunMoon,
  User,
  Users,
} from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { search } from '../../app/actions';
import {
  isNumberQuery,
  isOpenShortcut,
  isSearchable,
  matchActions,
  rangeOfQuery,
  SEARCH_QUERY_MAX,
  type StaticAction,
  type StaticActionId,
  scopeOfPath,
  staticActions,
} from '../../lib/command-menu';
import type { SearchGroup, SearchGroupId } from '../../lib/search-results';
import { methodologyPath, peoplePath, repoPath } from '../../lib/urls';
import { Button } from '../ui/button';
import { applyTheme, THEME_EVENT } from './theme-toggle';

const DEBOUNCE_MS = 150;

const GROUP_ICONS: Record<SearchGroupId, ReactNode> = {
  people: <User className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
  areas: <Folder className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
  prs: <GitPullRequest className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
  repos: <LayoutDashboard className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
};

const ACTION_ICONS: Record<StaticActionId, ReactNode> = {
  theme: <SunMoon className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
  'copy-link': <Link2 className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
  methodology: <BookOpen className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
  dashboard: <LayoutDashboard className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
  people: <Users className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />,
};

type Status =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'done' }
  | { kind: 'error'; message: string };

const ITEM_CLASS =
  'flex min-h-9 cursor-pointer items-center gap-3 border-l-2 border-transparent px-3 py-2 text-sm data-[selected=true]:border-accent data-[selected=true]:bg-bg';
const HEADING_CLASS =
  '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-fg-muted';

/**
 * The command menu (UI 6): Cmd+K or Ctrl+K, or the header's search button, opens a dialog with a
 * cmdk combobox. Inside a repository it searches that repository's people, areas and pull requests
 * (the scope comes from the address), elsewhere public repositories and people. Typing is
 * debounced and goes to the `search` server action; `#123` jumps to a pull request; Up, Down,
 * Home, End and Enter move and choose; Escape closes and focus returns to where it was. A few
 * static actions sit under the results. Results are plain text in links built on the server.
 */
export function CommandMenu() {
  const router = useRouter();
  const pathname = usePathname();
  const scope = useMemo(() => scopeOfPath(pathname), [pathname]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<SearchGroup[]>([]);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [notice, setNotice] = useState('');
  // The row cmdk has selected, and the input, which names it for screen readers.
  const [active, setActive] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // Tells tests (and nothing else) that the shortcut and the button are wired up.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  // Where focus was when the menu opened: it goes back there when the menu closes.
  const previousFocus = useRef<HTMLElement | null>(null);
  // Only the latest request may answer: a slow earlier one is dropped.
  const latest = useRef(0);

  const changeOpen = useCallback((next: boolean) => {
    if (next && document.activeElement instanceof HTMLElement) {
      previousFocus.current = document.activeElement;
    }
    setOpen(next);
    if (!next) {
      latest.current += 1;
      setQuery('');
      setGroups([]);
      setStatus({ kind: 'idle' });
      setNotice('');
    }
  }, []);

  const openRef = useRef(false);
  openRef.current = open;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isOpenShortcut(event)) return;
      event.preventDefault();
      changeOpen(!openRef.current);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [changeOpen]);

  useEffect(() => {
    if (!open) return;
    const text = query.trim();
    if (!isSearchable(text)) {
      latest.current += 1;
      setGroups([]);
      setStatus({ kind: 'idle' });
      return;
    }
    const id = ++latest.current;
    setStatus({ kind: 'loading' });
    const timer = setTimeout(() => {
      search({ scope, q: text, range: rangeOfQuery(window.location.search) })
        .then((response) => {
          if (id !== latest.current) return;
          if (response.ok) {
            setGroups(response.groups);
            setStatus({ kind: 'done' });
          } else {
            setGroups([]);
            setStatus({ kind: 'error', message: response.message });
          }
        })
        .catch(() => {
          if (id !== latest.current) return;
          setGroups([]);
          setStatus({ kind: 'error', message: 'Search is not available right now.' });
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [open, query, scope]);

  const actions = useMemo(() => matchActions(staticActions(scope), query), [scope, query]);

  // cmdk tracks the selected row but does not always publish it as the input's
  // `aria-activedescendant`; say it here, after the rows are in the document.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `groups` and `actions` are the rows the effect reads from the document, so it runs again when they change
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const row = [...document.querySelectorAll('[cmdk-item]')].find(
      (element) => element.getAttribute('data-value') === active,
    );
    if (row?.id) input.setAttribute('aria-activedescendant', row.id);
    else input.removeAttribute('aria-activedescendant');
  }, [active, groups, actions]);

  const firstKey =
    groups.find((group) => group.items.length > 0)?.items[0]?.key ??
    (actions[0] ? `action:${actions[0].id}` : '');
  // Select the first row whenever the list changes, so Enter always does something sensible.
  useEffect(() => {
    setActive(firstKey);
  }, [firstKey]);

  const go = useCallback(
    (href: string) => {
      changeOpen(false);
      router.push(href);
    },
    [changeOpen, router],
  );

  const run = useCallback(
    (action: StaticAction) => {
      switch (action.id) {
        case 'theme': {
          const root = document.documentElement;
          const current =
            root.getAttribute('data-theme') ??
            (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
          const next = current === 'dark' ? 'light' : 'dark';
          applyTheme(next);
          window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: next }));
          changeOpen(false);
          return;
        }
        case 'copy-link':
          navigator.clipboard
            .writeText(window.location.href)
            .then(() => setNotice('Link copied.'))
            .catch(() => setNotice('Could not copy the link.'));
          return;
        case 'methodology':
          go(methodologyPath());
          return;
        case 'dashboard':
          if (scope) go(repoPath(scope.owner, scope.name));
          return;
        case 'people':
          if (scope) go(peoplePath(scope.owner, scope.name));
          return;
      }
    },
    [changeOpen, go, scope],
  );

  const text = query.trim();
  const searchable = isSearchable(text);
  const resultCount = groups.reduce((total, group) => total + group.items.length, 0);
  const announcement =
    notice ||
    (status.kind === 'loading'
      ? 'Searching'
      : status.kind === 'error'
        ? status.message
        : searchable && status.kind === 'done'
          ? resultCount === 0
            ? 'No results'
            : `${resultCount} ${resultCount === 1 ? 'result' : 'results'}`
          : '');

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      {/* The trigger gives Radix its default focus return; `onCloseAutoFocus` below prefers the element focused before. */}
      <Dialog.Trigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-keyshortcuts="Control+K Meta+K"
          title="Search (Ctrl+K or ⌘K)"
          data-ready={ready ? 'true' : undefined}
          className="gap-2"
        >
          <Search aria-hidden="true" />
          {/* The name is the visible word; on a phone only the icon shows, and the word stays for screen readers. */}
          <span className="max-sm:sr-only">Search</span>
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-fg/30" />
        <Dialog.Content
          data-testid="command-menu"
          onCloseAutoFocus={(event) => {
            // Back to where focus was before the menu opened (the header button when it was
            // clicked, the page's element when Ctrl+K was used); Radix would pick the button.
            const back = previousFocus.current;
            if (back?.isConnected) {
              event.preventDefault();
              back.focus();
            }
          }}
          className="fixed top-[10vh] left-1/2 z-50 w-[calc(100%-1rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-lg border border-border bg-surface shadow-lg"
        >
          <Dialog.Title className="sr-only">Search</Dialog.Title>
          <Dialog.Description className="sr-only">
            Search {scope ? `${scope.owner}/${scope.name}` : 'repositories and people'}, or run an
            action. Use the arrow keys to move and Enter to choose.
          </Dialog.Description>
          <Command
            shouldFilter={false}
            loop
            label="Search"
            value={active}
            onValueChange={setActive}
          >
            <div className="border-b border-border px-3">
              <Command.Input
                ref={inputRef}
                value={query}
                onValueChange={setQuery}
                maxLength={SEARCH_QUERY_MAX}
                aria-label="Search"
                placeholder={
                  scope
                    ? 'Search people, areas and pull requests, or type #123'
                    : 'Search repositories and people'
                }
                className="h-12 w-full bg-transparent text-base outline-none placeholder:text-fg-subtle"
              />
            </div>
            <Command.List className="max-h-[min(24rem,60vh)] overflow-y-auto py-1">
              {groups.map((group) => (
                <Command.Group key={group.id} heading={group.label} className={HEADING_CLASS}>
                  {group.items.map((item) => (
                    <Command.Item
                      key={item.key}
                      value={item.key}
                      onSelect={() => go(item.href)}
                      className={ITEM_CLASS}
                    >
                      {GROUP_ICONS[group.id]}
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span
                          className={`break-words ${item.mono ? 'font-mono text-[0.92em]' : ''}`}
                        >
                          {item.label}
                        </span>
                        {item.detail ? (
                          <span className="break-words text-xs text-fg-muted">{item.detail}</span>
                        ) : null}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
              {searchable && status.kind === 'done' && resultCount === 0 ? (
                <p className="px-3 py-2 text-sm text-fg-muted">
                  {isNumberQuery(text) ? 'No pull request with that number.' : 'No results.'}
                </p>
              ) : null}
              {status.kind === 'error' ? (
                <p className="px-3 py-2 text-sm">{status.message}</p>
              ) : null}
              {text !== '' && !searchable ? (
                <p className="px-3 py-2 text-sm text-fg-muted">Type at least 2 characters.</p>
              ) : null}
              {actions.length > 0 ? (
                <Command.Group heading="Actions" className={HEADING_CLASS}>
                  {actions.map((action) => (
                    <Command.Item
                      key={action.id}
                      value={`action:${action.id}`}
                      onSelect={() => run(action)}
                      className={ITEM_CLASS}
                    >
                      {ACTION_ICONS[action.id]}
                      {action.label}
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
            </Command.List>
            <div className="flex items-center justify-between gap-3 border-t border-border px-3 py-2 text-xs text-fg-muted">
              <span>
                {status.kind === 'loading' ? 'Searching…' : notice || 'Enter to open, Esc to close'}
              </span>
              <span>
                {scope ? `In ${scope.owner}/${scope.name}` : 'Across public repositories'}
              </span>
            </div>
          </Command>
          <div role="status" aria-live="polite" className="sr-only">
            {announcement}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
