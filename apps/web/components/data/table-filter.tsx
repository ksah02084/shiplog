'use client';

import { useEffect, useId, useState } from 'react';
import { Input } from '../ui/input';

interface TableFilterProps {
  /** The `id` of the table whose rows (`tr[data-filter]`) are shown or hidden. */
  tableId: string;
  label: string;
  /** Number of rows before filtering, for "N of M". */
  total: number;
}

/**
 * Client-side text filter for a server-rendered table (UI 4.4). The table is complete without
 * JavaScript; this only hides rows whose `data-filter` text does not contain the query, and
 * announces how many remain.
 */
export function TableFilter({ tableId, label, total }: TableFilterProps) {
  const inputId = useId();
  const [shown, setShown] = useState(total);
  const [ready, setReady] = useState(false);
  // Tells tests (and nothing else) that the change handler is attached.
  useEffect(() => setReady(true), []);

  const apply = (value: string) => {
    const query = value.trim().toLowerCase();
    const rows = document.querySelectorAll<HTMLElement>(`#${CSS.escape(tableId)} tr[data-filter]`);
    let visible = 0;
    for (const row of rows) {
      const match = query === '' || (row.dataset.filter ?? '').includes(query);
      row.hidden = !match;
      if (match) visible += 1;
    }
    setShown(visible);
  };

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-xs text-fg-muted">
        {label}
      </label>
      <Input
        id={inputId}
        type="search"
        autoComplete="off"
        data-ready={ready ? 'true' : undefined}
        onChange={(event) => apply(event.target.value)}
        className="h-8 max-w-xs"
      />
      <p role="status" className="text-xs text-fg-muted">
        Showing {shown} of {total}
      </p>
    </div>
  );
}
