import { formatDate } from '../../lib/format';
import { buildActivityStrip, type StripCell, summarizeStrip } from '../charts/activity-strip';
import { periodLabel } from '../charts/weekly-bars';

const CELL = 8;
const GAP = 2;
const HEIGHT = 16;
// Opacity of the accent for levels 1-4; level 0 is the border colour.
const OPACITY = [0, 0.3, 0.5, 0.75, 1] as const;

function cellTitle(cell: StripCell, granularity: 'week' | 'month'): string {
  if (granularity === 'week') {
    return `Week of ${formatDate(`${cell.start}T00:00:00Z`)}: ${cell.activeWeeks ? 'active' : 'no activity'}`;
  }
  return `${periodLabel(cell.start, { weeks: [cell.start], granularity: 'month' })}: active in ${cell.activeWeeks} of ${cell.weeks} weeks`;
}

/**
 * The weekly activity strip of the sustainability card (UI 2.4, METRICS 7.6): one cell per week,
 * filled when the person contributed that week. Drawn on the server as SVG; a week list is one
 * disclosure away, so the strip is never the only carrier of the data.
 */
export function ActivityStripView({
  weeks,
  active,
}: {
  weeks: readonly string[];
  active: readonly boolean[];
}) {
  const strip = buildActivityStrip(weeks, active);
  if (strip.cells.length === 0) {
    return <p className="text-fg-muted">No complete week with a contribution in this range.</p>;
  }
  const width = strip.cells.length * (CELL + GAP) - GAP;
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <svg
          role="img"
          aria-label={summarizeStrip(strip)}
          viewBox={`0 0 ${width} ${HEIGHT}`}
          preserveAspectRatio="none"
          className="h-4 w-full min-w-[12rem]"
        >
          {strip.cells.map((cell, index) => (
            <rect
              key={cell.start}
              x={index * (CELL + GAP)}
              y={0}
              width={CELL}
              height={HEIGHT}
              rx={2}
              className={cell.level === 0 ? 'fill-border-strong' : 'fill-accent'}
              fillOpacity={cell.level === 0 ? 1 : OPACITY[cell.level]}
            >
              <title>{cellTitle(cell, strip.granularity)}</title>
            </rect>
          ))}
        </svg>
      </div>
      <p className="text-xs text-fg-muted">
        {summarizeStrip(strip)} Stops before the week the analysis finished.
        {strip.granularity === 'month'
          ? ' One cell per month; darker means more active weeks.'
          : ''}
      </p>
      <details className="text-xs">
        <summary className="cursor-pointer text-fg-muted">Show as a list</summary>
        <section
          className="relative mt-2 max-h-48 overflow-auto"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so a keyboard user can scroll the list
          tabIndex={0}
          aria-label="Activity by period"
        >
          <table className="w-full text-left [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1">
            <caption className="sr-only">Active weeks by {strip.granularity}</caption>
            <thead className="sticky top-0 bg-surface text-fg-muted">
              <tr>
                <th scope="col">{strip.granularity === 'month' ? 'Month' : 'Week of'}</th>
                <th scope="col" className="text-right">
                  {strip.granularity === 'month' ? 'Active weeks' : 'Active'}
                </th>
              </tr>
            </thead>
            <tbody>
              {strip.cells.map((cell) => (
                <tr key={cell.start} className="border-t border-border">
                  <th scope="row" className="font-normal">
                    {periodLabel(cell.start, {
                      weeks: strip.cells.map((c) => c.start),
                      granularity: strip.granularity,
                    })}
                  </th>
                  <td className="text-right">
                    {strip.granularity === 'month'
                      ? `${cell.activeWeeks} of ${cell.weeks}`
                      : cell.activeWeeks
                        ? 'Yes'
                        : 'No'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </details>
    </div>
  );
}
