import { formatNumber } from '../../lib/format';
import { periodLabel, WEEKLY_METRIC_LABELS, type WeeklyBarsData } from './weekly-bars';

/**
 * Table alternative of the weekly chart (UI 2.4): one row per week (or month), one column per
 * series. Cell and row styles are set once on the table: a long history has thousands of cells, and
 * a class string on each would be most of the page.
 */
export function WeeklyBarsTable({ data }: { data: WeeklyBarsData }) {
  const unit = data.granularity === 'month' ? 'month' : 'week';
  return (
    <section
      className="relative max-h-80 overflow-auto"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so a keyboard user can scroll the table
      tabIndex={0}
      aria-label={`${WEEKLY_METRIC_LABELS[data.metric]} per ${unit}, table`}
    >
      <table className="w-full text-left [&_td]:px-2 [&_td]:py-1.5 [&_td]:text-right [&_tbody_th]:px-2 [&_tbody_th]:py-1.5 [&_tbody_th]:font-normal [&_tbody_tr]:border-b [&_tbody_tr]:border-border [&_tbody_tr:last-child]:border-0">
        <caption className="sr-only">
          {WEEKLY_METRIC_LABELS[data.metric]} per {unit}
        </caption>
        <thead className="sticky top-0 bg-surface text-fg-muted">
          <tr className="border-b border-border">
            <th scope="col" className="px-2 py-1.5 font-medium">
              {data.granularity === 'month' ? 'Month' : 'Week of'}
            </th>
            {data.series.map((series) => (
              <th key={series.key} scope="col" className="px-2 py-1.5 text-right font-medium">
                {series.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.weeks.map((week, index) => (
            <tr key={week}>
              <th scope="row">{periodLabel(week, data)}</th>
              {data.series.map((series) => (
                <td key={series.key}>{formatNumber(series.values[index] ?? 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
