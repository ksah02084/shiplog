import type { AreaModulePanel } from '@shiplog/db/read';
import { formatDate, formatInteger, formatShare } from '../../lib/format';
import { RiskLabel } from '../dashboard/modules-table';
import { PersonLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';
import { AsOfHeadBadge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

/**
 * The module's own figures (UI 4.6, METRICS 7.2): bus factor, risk and top owner, computed over
 * the module's own files only, so the panel states their line count (`module_ownership_lines`).
 * Nested modules are counted in their own panels, which is why this can differ from the totals
 * of the area above. Bus factor, risk and top owner appear here and nowhere else on the page. A
 * project risk, never a measure of a person.
 */
export function ModulePanel({
  owner,
  name,
  panel,
  range,
}: {
  owner: string;
  name: string;
  panel: AreaModulePanel;
  range: string;
}) {
  return (
    <section aria-labelledby="module-heading">
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle id="module-heading">Module (own files)</CardTitle>
          <div className="flex items-center gap-2">
            <AsOfHeadBadge />
            <HowComputed metricId="bus_factor" />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-fg-muted">
            Knowledge risk for the project, not a performance measure. These figures cover the{' '}
            <strong className="font-semibold text-fg">{formatInteger(panel.ownLines)}</strong>{' '}
            source and test lines of the module's own files; modules nested inside it are counted on
            their own pages, so this can differ from the ownership totals above.
          </p>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
            <div className="flex flex-col gap-0.5">
              <dt className="inline-flex items-center gap-1 text-xs text-fg-muted">
                Own lines
                <HowComputed metricId="ownership_lines" compact />
              </dt>
              <dd className="tabular font-semibold">{formatInteger(panel.ownLines)}</dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="inline-flex items-center gap-1 text-xs text-fg-muted">
                Bus factor
                <HowComputed metricId="bus_factor" compact />
              </dt>
              <dd className="tabular font-semibold">{panel.busFactor ?? '—'}</dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="inline-flex items-center gap-1 text-xs text-fg-muted">
                Risk
                <HowComputed metricId="modules_at_risk" compact />
              </dt>
              <dd className="font-semibold">
                <RiskLabel risk={panel.risk} />
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="inline-flex items-center gap-1 text-xs text-fg-muted">
                Top owner
                <HowComputed metricId="top_owner_share" compact />
              </dt>
              <dd className="font-semibold">
                {panel.topOwner ? (
                  <>
                    <PersonLink
                      owner={owner}
                      name={name}
                      identity={panel.topOwner.identity}
                      range={range}
                    >
                      {panel.topOwner.displayName}
                    </PersonLink>
                    {panel.topOwnerShare === null ? null : (
                      <span className="ml-2 font-normal text-fg-muted tabular">
                        {formatShare(panel.topOwnerShare)}
                      </span>
                    )}
                  </>
                ) : (
                  '—'
                )}
              </dd>
              {panel.topOwnerLastActiveAt ? (
                <dd className="inline-flex items-center gap-1 text-xs text-fg-muted">
                  Last active {formatDate(panel.topOwnerLastActiveAt)}
                  <HowComputed metricId="top_owner_last_active" compact />
                </dd>
              ) : null}
            </div>
          </dl>
        </CardContent>
      </Card>
    </section>
  );
}
