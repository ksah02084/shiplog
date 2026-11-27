import type { AreaDetail } from '@shiplog/db/read';
import { listedLines, toOwnershipBarInput } from '../../lib/area-view';
import { slotOf } from '../../lib/dashboard-view';
import { formatDate, formatInteger, formatShare, formatSurvivingLines } from '../../lib/format';
import { slotClass } from '../charts/palette';
import { OwnershipNotice } from '../dashboard/notices';
import { PersonLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';
import { AllTimeBadge, AsOfHeadBadge, Badge, UnlinkedBadge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { OwnershipBarView } from './ownership-bar-view';

/**
 * Ownership of the area's subtree (UI 4.6): the bar and the owners table, which is its table
 * alternative and always visible. The rows (people, the rest of the people, bots) add up to the
 * attributed lines; the lines nobody holds and the area's total close the table, so every share is
 * of the area's source and test lines (`area_share`, the denominator of the dashboard and the
 * profile). A HEAD snapshot, whatever the date range.
 */
export function OwnershipSection({
  owner,
  name,
  detail,
  range,
}: {
  owner: string;
  name: string;
  detail: Pick<AreaDetail, 'run' | 'ownership' | 'slots' | 'area'>;
  range: string;
}) {
  const { ownership, slots, run } = detail;
  const hasLines = ownership.totalLines > 0;
  const listed = listedLines(ownership);
  return (
    <section aria-labelledby="ownership-heading">
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle id="ownership-heading">Ownership</CardTitle>
          <div className="flex items-center gap-2">
            <AsOfHeadBadge />
            <HowComputed metricId="area_share" />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {hasLines ? (
            <>
              <OwnershipNotice run={run} />
              <OwnershipBarView input={toOwnershipBarInput(ownership, slots)} />
              <div className="relative overflow-x-auto" data-scroll-region>
                <table className="w-full min-w-[34rem] text-left [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-1.5">
                  <caption className="sr-only">
                    Who holds the surviving lines of this directory, with the lines nobody holds
                  </caption>
                  <thead className="border-b border-border text-fg-muted">
                    <tr>
                      <th scope="col" className="font-medium">
                        Person
                      </th>
                      <th scope="col" className="text-right font-medium">
                        <span className="inline-flex flex-row-reverse items-center gap-1">
                          <HowComputed metricId="surviving_lines" compact />
                          Surviving lines
                        </span>
                      </th>
                      <th scope="col" className="text-right font-medium">
                        <span className="inline-flex flex-row-reverse items-center gap-1">
                          <HowComputed metricId="area_share" compact />
                          Share of area
                        </span>
                      </th>
                      <th scope="col" className="font-medium">
                        <span className="inline-flex items-center gap-1">
                          Last change
                          <HowComputed metricId="area_last_change" compact />
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ownership.owners.map((row) => (
                      <tr key={row.personId} className="border-b border-border">
                        <th scope="row" className="text-left font-normal">
                          <span className="inline-flex items-start gap-2">
                            {/* On the first line of a name that wraps, not centred on all of it. */}
                            <span
                              aria-hidden="true"
                              className={`mt-[0.45rem] size-2 shrink-0 rounded-[2px] ${slotClass(slotOf(row.personId, slots))}`}
                            />
                            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                              <PersonLink
                                owner={owner}
                                name={name}
                                identity={row.identity}
                                range={range}
                              >
                                {row.displayName}
                              </PersonLink>
                              {row.isUnlinked ? <UnlinkedBadge /> : null}
                            </span>
                          </span>
                        </th>
                        <td className="text-right tabular">
                          {formatSurvivingLines(row.survivingLines)}
                        </td>
                        <td className="text-right tabular">{formatShare(row.share)}</td>
                        <td className="whitespace-nowrap tabular">{formatDate(row.lastAt)}</td>
                      </tr>
                    ))}
                    {ownership.otherPeople ? (
                      <tr className="border-b border-border text-fg-muted">
                        <th scope="row" className="text-left font-normal">
                          {formatInteger(ownership.otherPeople.count)} other{' '}
                          {ownership.otherPeople.count === 1 ? 'person' : 'people'}
                        </th>
                        <td className="text-right tabular">
                          {formatSurvivingLines(ownership.otherPeople.lines)}
                        </td>
                        <td className="text-right tabular">
                          {formatShare(ownership.otherPeople.lines / ownership.totalLines)}
                        </td>
                        <td>—</td>
                      </tr>
                    ) : null}
                    {ownership.bots ? (
                      <tr className="border-b border-border text-fg-muted">
                        <th scope="row" className="text-left font-normal">
                          <span className="inline-flex flex-wrap items-center gap-2">
                            Automated contributors ({formatInteger(ownership.bots.count)})
                            <Badge>Bot</Badge>
                          </span>
                        </th>
                        <td className="text-right tabular">
                          {formatSurvivingLines(ownership.bots.lines)}
                        </td>
                        <td className="text-right tabular">
                          {formatShare(ownership.bots.lines / ownership.totalLines)}
                        </td>
                        <td>—</td>
                      </tr>
                    ) : null}
                  </tbody>
                  <tfoot>
                    <tr className="border-b border-border font-medium">
                      <th scope="row" className="text-left">
                        Attributed lines
                      </th>
                      <td className="text-right tabular" data-testid="attributed-lines">
                        {formatInteger(listed)}
                      </td>
                      <td className="text-right tabular">
                        {formatShare(listed / ownership.totalLines)}
                      </td>
                      <td />
                    </tr>
                    <tr className="border-b border-border text-fg-muted">
                      <th scope="row" className="text-left font-normal">
                        <span className="inline-flex items-center gap-1">
                          Not attributed
                          <HowComputed metricId="ownership_coverage" compact />
                        </span>
                      </th>
                      <td className="text-right tabular">
                        {formatInteger(ownership.unattributedLines)}
                      </td>
                      <td className="text-right tabular">
                        {formatShare(ownership.unattributedLines / ownership.totalLines)}
                      </td>
                      <td />
                    </tr>
                    <tr className="font-medium">
                      <th scope="row" className="text-left">
                        Source and test lines at HEAD
                      </th>
                      <td className="text-right tabular">{formatInteger(ownership.totalLines)}</td>
                      <td className="text-right tabular">{formatShare(1)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                <AsOfHeadBadge /> Surviving lines and shares are a snapshot of the code at HEAD.
                <AllTimeBadge /> Last change covers the whole history. Bots hold lines but are never
                ranked as owners.
              </p>
            </>
          ) : (
            <p className="text-fg-muted">
              This directory has no source or test lines at HEAD, so there is no code ownership to
              show. Documentation and configuration are not part of ownership.
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
