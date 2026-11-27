import type { PersonAreasTab, PersonRef } from '@shiplog/db/read';
import { PERSON_TAB_LIMIT } from '@shiplog/db/read';
import { TriangleAlert } from 'lucide-react';
import { formatDate, formatInteger, formatShare } from '../../lib/format';
import { personSortDir } from '../../lib/person-params';
import { countHeldModules, nextSortDir, toPersonTreemapData } from '../../lib/person-view';
import { personPath } from '../../lib/urls';
import { RISK_LABELS } from '../charts/areas-treemap';
import { AreasTreemapChart } from '../charts/areas-treemap-chart';
import { ChartCard } from '../charts/chart-card';
import { AreaLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';
import { SortHeader } from '../data/sort-header';
import { AllTimeBadge, AsOfHeadBadge, Badge } from '../ui/badge';
import { ShareLegend } from './share-legend';

/**
 * The areas tab (UI 4.5 `tab=areas`): a treemap of the repository's modules with the person's
 * highlighted (and a table of the same modules as its alternative), and the table of every area
 * where they have surviving code: lines alive and share of the area (HEAD snapshots), effective
 * lines added (follows the range) and last change (all time).
 */
export function AreasTab({
  owner,
  name,
  person,
  tab,
  range,
}: {
  owner: string;
  name: string;
  person: PersonRef;
  tab: PersonAreasTab;
  range: string;
}) {
  const href = (key: string) =>
    personPath(owner, name, person.identity, {
      range,
      tab: 'areas',
      sort: key,
      dir: nextSortDir(tab.sort, key, personSortDir),
    });
  const direction = (key: string) => (tab.sort.key === key ? tab.sort.dir : null);
  const treemap = toPersonTreemapData(tab.modules, person.displayName);
  const ranged = range !== 'all';
  const { held, drawn } = countHeldModules(tab.modules);
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="areas-map-heading" className="flex flex-col gap-3">
        <h2 id="areas-map-heading" className="text-base font-semibold">
          Modules
        </h2>
        {tab.modules.length === 0 ? (
          <p className="text-fg-muted">This repository has no modules with lines of their own.</p>
        ) : (
          <ChartCard
            title="Modules by lines of code, shaded by this person's share"
            action={
              <div className="flex items-center gap-2">
                <AsOfHeadBadge />
                <HowComputed metricId="ownership_lines" />
              </div>
            }
            chart={
              <div className="flex flex-col gap-3">
                <AreasTreemapChart data={treemap} owner={owner} name={name} range={range} />
                <ShareLegend name={person.displayName} />
              </div>
            }
            table={
              <div className="relative max-h-80 overflow-auto">
                <table className="w-full min-w-[28rem] text-left [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-1.5">
                  <caption className="sr-only">
                    Modules and the share of each held by {person.displayName}
                  </caption>
                  <thead className="sticky top-0 border-b border-border bg-surface text-fg-muted">
                    <tr>
                      <th scope="col" className="font-medium">
                        Module
                      </th>
                      <th scope="col" className="text-right font-medium">
                        Lines
                      </th>
                      <th scope="col" className="text-right font-medium">
                        Their share
                      </th>
                      <th scope="col" className="font-medium">
                        Risk
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {tab.modules.map((module) => (
                      <tr key={module.path} className="border-b border-border last:border-0">
                        <th scope="row" className="text-left font-normal">
                          <AreaLink owner={owner} name={name} path={module.path} range={range}>
                            {module.path === '' ? '(root)' : module.path}
                          </AreaLink>
                        </th>
                        <td className="text-right tabular">{formatInteger(module.lines)}</td>
                        <td className="text-right tabular">
                          {module.share > 0 ? formatShare(module.share) : '—'}
                        </td>
                        <td>
                          {module.risk === 'none' ? (
                            <span className="text-fg-muted">None</span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-medium">
                              <TriangleAlert className="size-3.5 text-warn" aria-hidden="true" />
                              {RISK_LABELS[module.risk]}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            }
            footer={
              <p className="text-xs text-fg-muted">
                {held === 0
                  ? `${person.displayName} holds none of the ${drawn} modules drawn.`
                  : `${person.displayName} holds part of ${held} of the ${drawn} modules drawn.`}{' '}
                Tile size is the module's own lines, and its share is the part of those files they
                wrote; a heavy outline with a ▲ label marks knowledge risk. HEAD snapshot, whatever
                the date range.
              </p>
            }
          />
        )}
      </section>

      <section aria-labelledby="areas-table-heading" className="flex flex-col gap-3">
        <h2 id="areas-table-heading" className="text-base font-semibold">
          Areas
          <span className="ml-2 text-sm font-normal text-fg-muted">
            {formatInteger(tab.total)} with code by this person
          </span>
        </h2>
        {tab.total > tab.rows.length ? (
          <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
            Showing the first {formatInteger(PERSON_TAB_LIMIT)} of {formatInteger(tab.total)} in the
            current order.
          </p>
        ) : null}
        <div className="rounded-lg border border-border bg-surface p-2">
          <div className="relative overflow-x-auto" data-scroll-region>
            <table className="w-full min-w-[40rem] text-left [&_tbody_td]:px-3 [&_tbody_td]:py-2 [&_tbody_td]:text-right [&_tbody_td]:tabular [&_tbody_th]:px-3 [&_tbody_th]:py-2 [&_tbody_th]:text-left [&_tbody_th]:font-normal [&_tbody_tr]:border-b [&_tbody_tr]:border-border [&_tbody_tr:last-child]:border-0">
              <caption className="sr-only">
                Areas where {person.displayName} has surviving code
              </caption>
              <thead className="border-b border-border text-fg-muted">
                <tr>
                  <SortHeader
                    label="Area"
                    href={href('area')}
                    direction={direction('area')}
                    align="left"
                  />
                  <SortHeader
                    label="Surviving lines"
                    href={href('surviving')}
                    direction={direction('surviving')}
                    info={<HowComputed metricId="surviving_lines" compact />}
                  />
                  <SortHeader
                    label="Share of area"
                    href={href('share')}
                    direction={direction('share')}
                    info={<HowComputed metricId="area_share" compact />}
                  />
                  <SortHeader
                    label="Effective lines added"
                    href={href('lines')}
                    direction={direction('lines')}
                    info={<HowComputed metricId="lines_added_effective" compact />}
                  />
                  <SortHeader
                    label="Last change"
                    href={href('last')}
                    direction={direction('last')}
                    info={<HowComputed metricId="area_last_change" compact />}
                  />
                </tr>
              </thead>
              <tbody>
                {tab.rows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-fg-muted">
                      No area holds surviving code by this person.
                    </td>
                  </tr>
                ) : (
                  tab.rows.map((area) => (
                    <tr key={area.path}>
                      <th scope="row" className="break-all">
                        <AreaLink owner={owner} name={name} path={area.path} range={range}>
                          {area.path === '' ? '(root)' : area.path}
                        </AreaLink>
                        {area.isModule ? (
                          <span className="ml-2 inline-block">
                            <Badge>module</Badge>
                          </span>
                        ) : null}
                      </th>
                      <td>{formatInteger(area.survivingLines)}</td>
                      <td>{formatShare(area.share)}</td>
                      <td>{area.linesAdded === null ? '—' : formatInteger(area.linesAdded)}</td>
                      <td className="whitespace-nowrap">{formatDate(area.lastChangeAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
          <AsOfHeadBadge /> Surviving lines and shares are a snapshot of the code at HEAD.
          {ranged ? (
            <>
              {' '}
              <AllTimeBadge /> Last change covers the whole history. Effective lines follow the
              selected range
              {tab.rangeLimited
                ? '; areas more than two levels deep that are not modules have no weekly series, so they show a dash'
                : ''}
              .
            </>
          ) : null}{' '}
          A directory whose only subdirectory holds the same lines is listed once, as that
          subdirectory.
        </p>
      </section>
    </div>
  );
}
