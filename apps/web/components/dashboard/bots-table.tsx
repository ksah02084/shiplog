import type { PersonRow } from '@shiplog/db/read';
import { formatInteger } from '../../lib/format';
import { HowComputed } from '../data/how-computed';
import { PersonCell } from '../data/person-cell';

/** Automated contributors (UI 4.3 item 8), collapsed: bots are listed apart and never counted above. */
export function BotsTable({
  owner,
  name,
  bots,
  total,
  range,
}: {
  owner: string;
  name: string;
  bots: readonly PersonRow[];
  total: number;
  range: string;
}) {
  if (bots.length === 0) return null;
  return (
    <details className="rounded-lg border border-border bg-surface">
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">
        Automated contributors ({formatInteger(total)})
      </summary>
      <p className="px-4 pb-2 text-xs text-fg-muted">
        Bot activity is shown only here. It is left out of the figures, charts and tables above, and
        counted with the same definitions as for people, for the selected date range.
      </p>
      <div className="relative overflow-x-auto px-4 pb-4">
        <table className="w-full text-left">
          <caption className="sr-only">
            Automated contributors, excluded from every figure above
          </caption>
          <thead className="border-b border-border text-fg-muted">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Account
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                <span className="inline-flex flex-row-reverse items-center gap-1">
                  <HowComputed metricId="commits" compact />
                  Commits
                </span>
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                <span className="inline-flex flex-row-reverse items-center gap-1">
                  <HowComputed metricId="prs_merged" compact />
                  PRs merged
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {bots.map((bot) => (
              <tr key={bot.personId} className="border-b border-border last:border-0">
                <th scope="row" className="px-3 py-2 text-left font-normal">
                  <PersonCell
                    owner={owner}
                    name={name}
                    person={bot}
                    slot={null}
                    range={range}
                    isBot
                  />
                </th>
                <td className="px-3 py-2 text-right tabular">{formatInteger(bot.commits)}</td>
                <td className="px-3 py-2 text-right tabular">{formatInteger(bot.prsMerged)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
