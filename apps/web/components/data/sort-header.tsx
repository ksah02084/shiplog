import { ArrowDown, ArrowUp } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

interface SortHeaderProps {
  label: string;
  /** Where clicking the header goes: the column's natural direction, or the reverse if active. */
  href: string;
  /** `null` when the table is not sorted by this column. */
  direction: 'asc' | 'desc' | null;
  align?: 'left' | 'right';
  /** An info button for the column's metric. */
  info?: ReactNode;
  className?: string;
}

/**
 * A sortable column header (UI 5 `SortableTable`): a plain link that changes the `sort` and `dir`
 * query parameters, so sorting works without JavaScript and every ordering is a shareable URL.
 */
export function SortHeader({
  label,
  href,
  direction,
  align = 'right',
  info,
  className = '',
}: SortHeaderProps) {
  const ariaSort = direction === null ? 'none' : direction === 'asc' ? 'ascending' : 'descending';
  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      className={`px-2 py-2 align-middle font-medium ${align === 'right' ? 'text-right' : 'text-left'} ${className}`}
    >
      <span
        className={`inline-flex items-center gap-1 ${align === 'right' ? 'flex-row-reverse' : ''}`}
      >
        {info}
        <Link
          href={href}
          prefetch={false}
          className="inline-flex items-center gap-1 text-fg-muted no-underline hover:underline"
        >
          {label}
          {direction === 'asc' ? <ArrowUp className="size-3" aria-hidden="true" /> : null}
          {direction === 'desc' ? <ArrowDown className="size-3" aria-hidden="true" /> : null}
        </Link>
      </span>
    </th>
  );
}
