import type { PeopleSort, PersonRow, PersonSlot, SortDir } from '@shiplog/db/read';
import { defaultSortDir } from '@shiplog/db/read';
import { HowComputed } from '../data/how-computed';
import { PersonCell } from '../data/person-cell';
import { SortHeader } from '../data/sort-header';
import { AllTimeBadge, AsOfHeadBadge, UnlinkedBadge } from '../ui/badge';
import { PEOPLE_COLUMNS, PEOPLE_GROUPS } from './people-columns';

type ColumnKey = Exclude<PeopleSort, 'name'>;

interface PeopleTableProps {
  owner: string;
  name: string;
  rows: readonly PersonRow[];
  slots: readonly PersonSlot[];
  range: string;
  /** The columns to show, in order. */
  columns: readonly ColumnKey[];
  /** Grouped headers above the columns (full people table). */
  grouped?: boolean;
  sort: { key: PeopleSort; dir: SortDir };
  /** URL of this table sorted by `sort` and `dir` (`dir` omitted when it is the default). */
  sortHref: (sort: PeopleSort, dir: SortDir | undefined) => string;
  /** The `id` of the `<table>`, for the client-side filter. */
  id?: string;
  caption: string;
  emptyText: string;
}

/**
 * People table (UI 4.3, 4.4): server-rendered sortable headers, one metric per column and no
 * composite score (ADR 0005). Names are links; people with a chart colour carry it as a swatch.
 * The first column sticks while the rest scrolls on a narrow screen.
 */
export function PeopleTable({
  owner,
  name,
  rows,
  slots,
  range,
  columns,
  grouped = false,
  sort,
  sortHref,
  id,
  caption,
  emptyText,
}: PeopleTableProps) {
  const slotOf = (personId: number) =>
    slots.find((slot) => slot.personId === personId)?.slot ?? null;
  const next = (key: PeopleSort): { dir: SortDir | undefined } => {
    // Clicking the active column reverses it; any other column starts in its natural direction.
    const dir = sort.key === key ? (sort.dir === 'asc' ? 'desc' : 'asc') : defaultSortDir(key);
    return { dir: dir === defaultSortDir(key) ? undefined : dir };
  };
  const directionOf = (key: PeopleSort) => (sort.key === key ? sort.dir : null);
  const shown = columns.map((key) => PEOPLE_COLUMNS[key as ColumnKey]);
  const hasSnapshot = shown.some((column) => column.range === 'snapshot');
  const hasAllTime = range !== 'all' && shown.some((column) => column.range === 'all_time');

  return (
    <div className="flex flex-col gap-2">
      <div className="relative overflow-x-auto" data-scroll-region>
        <table
          id={id}
          className="w-full min-w-[40rem] text-left [&_tbody_td]:px-3 [&_tbody_td]:py-2 [&_tbody_td]:text-right [&_tbody_td]:whitespace-nowrap [&_tbody_td]:tabular [&_tbody_th]:sticky [&_tbody_th]:left-0 [&_tbody_th]:max-w-[10rem] [&_tbody_th]:bg-surface [&_tbody_th]:px-3 [&_tbody_th]:py-2 [&_tbody_th]:text-left [&_tbody_th]:font-normal [&_tbody_th]:whitespace-nowrap sm:[&_tbody_th]:max-w-none [&_tbody_tr]:border-b [&_tbody_tr]:border-border [&_tbody_tr:last-child]:border-0"
        >
          <caption className="sr-only">{caption}</caption>
          <thead className="border-b border-border text-fg-muted">
            {grouped ? (
              <tr className="border-b border-border">
                <td className="sticky left-0 bg-surface" />
                {PEOPLE_GROUPS.map((group) => (
                  <th
                    key={group.label}
                    scope="colgroup"
                    colSpan={group.columns.length}
                    className="border-l border-border px-3 py-1.5 text-left text-xs font-semibold tracking-wide text-fg uppercase"
                  >
                    {group.label}
                  </th>
                ))}
              </tr>
            ) : null}
            <tr>
              <SortHeader
                label="Person"
                href={sortHref('name', next('name').dir)}
                direction={directionOf('name')}
                align="left"
                className="sticky left-0 bg-surface"
              />
              {(grouped ? PEOPLE_GROUPS.flatMap((group) => group.columns) : columns).map((key) => {
                const column = PEOPLE_COLUMNS[key];
                return (
                  <SortHeader
                    key={key}
                    label={column.label}
                    href={sortHref(key, next(key).dir)}
                    direction={directionOf(key)}
                    info={<HowComputed metricId={column.metricId} compact />}
                  />
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={shown.length + 1} className="px-3 py-6 text-center text-fg-muted">
                  {emptyText}
                </td>
              </tr>
            ) : (
              rows.map((person) => (
                <tr
                  key={person.personId}
                  data-filter={`${person.displayName} ${person.identity}`.toLowerCase()}
                >
                  <th scope="row">
                    <PersonCell
                      owner={owner}
                      name={name}
                      person={person}
                      slot={slotOf(person.personId)}
                      range={range}
                    />
                  </th>
                  {(grouped ? PEOPLE_GROUPS.flatMap((group) => group.columns) : columns).map(
                    (key) => (
                      <td key={key}>{PEOPLE_COLUMNS[key].cell(person)}</td>
                    ),
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {rows.some((person) => person.isUnlinked) ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <UnlinkedBadge /> No GitHub account matched; add a .mailmap entry to merge identities.
        </p>
      ) : null}
      {hasSnapshot || hasAllTime ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
          {hasSnapshot ? (
            <>
              <AsOfHeadBadge /> Share of current code is a snapshot of the code at HEAD.
            </>
          ) : null}
          {hasAllTime ? (
            <>
              <AllTimeBadge /> Last active, tenure and time to merge cover the whole history.
            </>
          ) : null}{' '}
          Other columns follow the selected range.
        </p>
      ) : null}
    </div>
  );
}
