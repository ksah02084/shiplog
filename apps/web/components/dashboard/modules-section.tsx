import type { DashboardModule, PersonSlot, RepoDashboard } from '@shiplog/db/read';
import Link from 'next/link';
import { slotOf, toTreemapData } from '../../lib/dashboard-view';
import { areaPath } from '../../lib/urls';
import { AreasTreemapChart } from '../charts/areas-treemap-chart';
import { ChartCard } from '../charts/chart-card';
import { slotClass } from '../charts/palette';
import { HowComputed } from '../data/how-computed';
import { AsOfHeadBadge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { ModulesTable } from './modules-table';
import { OwnershipNotice } from './notices';

function OwnerLegend({
  modules,
  slots,
}: {
  modules: readonly DashboardModule[];
  slots: readonly PersonSlot[];
}) {
  const present = new Set(
    modules.map((module) => slotOf(module.topOwner?.personId ?? null, slots)),
  );
  const entries = [
    ...slots
      .filter((slot) => present.has(slot.slot))
      .map((slot) => ({
        key: String(slot.slot),
        slot: slot.slot as number | null,
        label: slot.displayName,
      })),
    ...(present.has(null) ? [{ key: 'others', slot: null, label: 'Others' }] : []),
  ];
  return (
    <ul
      aria-label="Colour is the module's top owner"
      className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted"
    >
      <li className="font-medium">Top owner:</li>
      {entries.map((entry) => (
        <li key={entry.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className={`size-2.5 rounded-[2px] ${slotClass(entry.slot)}`} />
          {entry.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Modules treemap with its table alternative (UI 4.3 item 5) and the knowledge-risk list. Module
 * figures are HEAD snapshots: they ignore the date range.
 */
export function ModulesSection({
  owner,
  name,
  dashboard,
}: {
  owner: string;
  name: string;
  dashboard: RepoDashboard;
}) {
  const { modules, slots, run } = dashboard;
  const range = dashboard.range?.param ?? 'all';
  const data = toTreemapData(modules, slots);
  const drawn = modules.filter((module) => module.ownershipLines > 0);
  const atRisk = modules.filter((module) => module.risk !== 'none');
  const partialCoverage = modules.some((module) => module.coverage < 0.999);
  const notice = <OwnershipNotice run={run} />;

  return (
    <section aria-labelledby="modules-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="modules-heading" className="text-base font-semibold">
          Areas
        </h2>
        <Link href={areaPath(owner, name, '', { range })} prefetch={false} className="text-sm">
          Browse all areas
        </Link>
      </div>
      <ChartCard
        title="Modules by size and top owner"
        action={
          <div className="flex items-center gap-2">
            <AsOfHeadBadge />
            <HowComputed metricId="ownership_lines" />
          </div>
        }
        footer={
          <p className="text-xs text-fg-muted">
            Modules are a snapshot of the code at HEAD
            {range === 'all' ? '.' : ' and do not follow the selected range.'}
          </p>
        }
        chart={
          <div className="flex flex-col gap-3">
            {notice}
            {drawn.length > 0 ? (
              <>
                <AreasTreemapChart data={data} owner={owner} name={name} range={range} />
                <OwnerLegend modules={drawn} slots={slots} />
              </>
            ) : (
              <p className="text-fg-muted">No module has source or test lines to draw.</p>
            )}
          </div>
        }
        table={
          <div className="flex flex-col gap-3">
            {notice}
            <ModulesTable
              owner={owner}
              name={name}
              modules={modules}
              slots={slots}
              range={range}
              caption="Modules with size, top owner, bus factor and risk"
              showCoverage={partialCoverage}
            />
          </div>
        }
      />
      <Card id="knowledge-risk">
        <CardHeader>
          <CardTitle>Knowledge risk</CardTitle>
          <div className="flex items-center gap-2">
            <AsOfHeadBadge />
            <HowComputed metricId="bus_factor" />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-fg-muted">
            Knowledge risk for the project, not a performance measure. Modules where one person
            holds most of the knowledge, or whose owners have been away for six months.
            {range === 'all'
              ? ' This is a snapshot at HEAD.'
              : ' This is a snapshot at HEAD and does not follow the selected range.'}
          </p>
          {atRisk.length > 0 ? (
            <ModulesTable
              owner={owner}
              name={name}
              modules={atRisk}
              slots={slots}
              range={range}
              caption="Modules at risk"
              showCoverage={partialCoverage}
            />
          ) : (
            <p>No modules at risk.</p>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
