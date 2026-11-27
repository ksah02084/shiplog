import type { PersonTab } from '@shiplog/db/read';
import Link from 'next/link';
import { personPath } from '../../lib/urls';

const TABS: { tab: PersonTab; label: string }[] = [
  { tab: 'overview', label: 'Overview' },
  { tab: 'prs', label: 'Pull requests' },
  { tab: 'reviews', label: 'Reviews' },
  { tab: 'areas', label: 'Areas' },
];

/**
 * The profile's sections as plain links (UI 4.5): each tab is a URL, so a tab survives reload and
 * can be shared. The range is kept; the sort and metric of one tab do not apply to another.
 */
export function PersonTabs({
  owner,
  name,
  identity,
  active,
  range,
}: {
  owner: string;
  name: string;
  identity: string;
  active: PersonTab;
  range: string;
}) {
  return (
    <nav aria-label="Profile sections" className="border-b border-border">
      <ul className="-mb-px flex flex-wrap gap-1">
        {TABS.map(({ tab, label }) => {
          const current = tab === active;
          return (
            <li key={tab}>
              <Link
                href={personPath(owner, name, identity, { range, tab })}
                prefetch={false}
                aria-current={current ? 'page' : undefined}
                className={`inline-flex min-h-[44px] items-center border-b-2 px-3 text-sm no-underline ${
                  current
                    ? 'border-accent font-semibold text-fg'
                    : 'border-transparent text-fg-muted hover:text-fg'
                }`}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
