import type { DashboardModule, PersonSlot } from '@shiplog/db/read';
import { TriangleAlert } from 'lucide-react';
import { slotOf } from '../../lib/dashboard-view';
import { formatDate, formatInteger, formatShare } from '../../lib/format';
import { RISK_LABELS } from '../charts/areas-treemap';
import { slotClass } from '../charts/palette';
import { AreaLink, PersonLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';

/** Risk marker: always an icon and words, never colour alone (UI 7). */
export function RiskLabel({ risk }: { risk: DashboardModule['risk'] }) {
  if (risk === 'none') return <span className="text-fg-muted">None</span>;
  return (
    <span className="inline-flex items-center gap-1 font-medium">
      <TriangleAlert className="size-3.5 text-warn" aria-hidden="true" />
      {RISK_LABELS[risk]}
    </span>
  );
}

interface ModulesTableProps {
  owner: string;
  name: string;
  modules: readonly DashboardModule[];
  slots: readonly PersonSlot[];
  range: string;
  caption: string;
  /** Show the coverage column (only useful when ownership was sampled or partial). */
  showCoverage?: boolean;
}

/**
 * Modules as a table: the treemap's table alternative and, filtered to the risky ones, the
 * knowledge-risk list. Bus factor, top owner and risk are the module's own figures (METRICS 7.2).
 */
export function ModulesTable({
  owner,
  name,
  modules,
  slots,
  range,
  caption,
  showCoverage = false,
}: ModulesTableProps) {
  return (
    <div className="relative max-h-96 overflow-auto">
      <table className="w-full min-w-[36rem] text-left">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 border-b border-border bg-surface text-fg-muted">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              Module
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              <span className="inline-flex flex-row-reverse items-center gap-1">
                <HowComputed metricId="ownership_lines" compact />
                Lines
              </span>
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Top owner
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              <span className="inline-flex flex-row-reverse items-center gap-1">
                <HowComputed metricId="top_owner_share" compact />
                Share
              </span>
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              <span className="inline-flex flex-row-reverse items-center gap-1">
                <HowComputed metricId="bus_factor" compact />
                Bus factor
              </span>
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              <span className="inline-flex items-center gap-1">
                Owner last active
                <HowComputed metricId="top_owner_last_active" compact />
              </span>
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Risk
            </th>
            {showCoverage ? (
              <th scope="col" className="px-3 py-2 text-right font-medium">
                <span className="inline-flex flex-row-reverse items-center gap-1">
                  <HowComputed metricId="ownership_coverage" compact />
                  Coverage
                </span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {modules.map((module) => {
            const slot = slotOf(module.topOwner?.personId ?? null, slots);
            return (
              <tr key={module.areaId} className="border-b border-border last:border-0">
                <th scope="row" className="px-3 py-2 text-left font-normal whitespace-nowrap">
                  {module.isRoot ? (
                    <AreaLink owner={owner} name={name} path="" range={range}>
                      (root)
                    </AreaLink>
                  ) : (
                    <AreaLink owner={owner} name={name} path={module.path} range={range} />
                  )}
                </th>
                <td className="px-3 py-2 text-right tabular">
                  {formatInteger(module.ownershipLines)}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {module.topOwner ? (
                    <span className="inline-flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={`size-2 shrink-0 rounded-[2px] ${slotClass(slot)}`}
                      />
                      <PersonLink
                        owner={owner}
                        name={name}
                        identity={module.topOwner.identity}
                        range={range}
                      >
                        {module.topOwner.displayName}
                      </PersonLink>
                    </span>
                  ) : (
                    <span className="text-fg-muted">—</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right tabular">
                  {module.topOwnerShare === null ? '—' : formatShare(module.topOwnerShare)}
                </td>
                <td className="px-3 py-2 text-right tabular">{module.busFactor ?? '—'}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {module.topOwnerLastActiveAt ? formatDate(module.topOwnerLastActiveAt) : '—'}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <RiskLabel risk={module.risk} />
                </td>
                {showCoverage ? (
                  <td className="px-3 py-2 text-right tabular">{formatShare(module.coverage)}</td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
