import type { AreaDetail, RepoRef } from '@shiplog/db/read';
import Link from 'next/link';
import { describeFileClasses } from '../../lib/area-view';
import { formatInteger, formatNumber } from '../../lib/format';
import type { KeptParams } from '../../lib/range-href';
import { areaPath, repoPath } from '../../lib/urls';
import { buildRunDetails } from '../dashboard/run-details';
import { RunDetailsSheet } from '../dashboard/run-details-sheet';
import { AreaLink } from '../data/entity-links';
import { RangePicker } from '../data/range-picker';
import { StatTile } from '../data/stat-tile';
import { AllTimeBadge, AsOfHeadBadge, Badge } from '../ui/badge';

interface AreaHeaderProps {
  repo: RepoRef;
  detail: Pick<AreaDetail, 'run' | 'area' | 'breadcrumbs' | 'ownership'>;
  range: string;
  /** Other view parameters the range links keep (`metric`, `sort`, `dir`). */
  kept: KeptParams;
}

/**
 * Area header (UI 4.6): the breadcrumb (every ancestor is a link), the path in monospace with its
 * module badge, the "Data as of" line, the range picker and the key figures: files by class (a HEAD
 * snapshot) and the subtree's contributors, commits and effective lines (all time).
 */
export function AreaHeader({ repo, detail, range, kept }: AreaHeaderProps) {
  const { area, breadcrumbs, run, ownership } = detail;
  const { owner, name } = repo;
  const ancestors = breadcrumbs.slice(0, -1);
  return (
    <header className="flex flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-sm">
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <li>
            <Link href={repoPath(owner, name, { range })} className="font-mono" prefetch={false}>
              {owner}/{name}
            </Link>
          </li>
          {area.isRoot ? (
            <>
              <li aria-hidden="true" className="text-fg-subtle">
                /
              </li>
              <li aria-current="page">Areas</li>
            </>
          ) : (
            ancestors.map((crumb) => (
              <li key={crumb.path} className="flex items-center gap-2">
                <span aria-hidden="true" className="text-fg-subtle">
                  /
                </span>
                <AreaLink owner={owner} name={name} path={crumb.path} range={range}>
                  {crumb.path === '' ? 'Areas' : crumb.name}
                </AreaLink>
              </li>
            ))
          )}
          {area.isRoot ? null : (
            <li className="flex items-center gap-2" aria-current="page">
              <span aria-hidden="true" className="text-fg-subtle">
                /
              </span>
              <span className="font-mono break-all">{area.name}</span>
            </li>
          )}
        </ol>
      </nav>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-mono text-2xl font-semibold tracking-tight break-all">
            {area.isRoot ? `${owner}/${name}` : area.path}
          </h1>
          {area.isModule ? <Badge>{area.isRoot ? 'Root module' : 'Module'}</Badge> : null}
        </div>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <RunDetailsSheet details={buildRunDetails(run)} />
        </p>
      </div>
      <RangePicker path={areaPath(owner, name, area.path)} range={range} kept={kept} />
      <section aria-labelledby="area-facts-heading" className="flex flex-col gap-2">
        <h2 id="area-facts-heading" className="sr-only">
          Key figures
        </h2>
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          <StatTile
            metricId="area_files"
            value={area.fileCount}
            detail={describeFileClasses(area.filesByClass)}
            badge={<AsOfHeadBadge />}
          />
          <StatTile metricId="contributors" value={area.contributors} badge={<AllTimeBadge />} />
          <StatTile metricId="commits" value={area.commits} badge={<AllTimeBadge />} />
          <StatTile
            metricId="ownership_coverage"
            value={ownership.coverage}
            // Nothing to blame in a directory without source or test lines: no figure, not 100%.
            valueNode={ownership.totalLines > 0 ? undefined : <span>—</span>}
            detail={
              ownership.totalLines > 0 ? 'of source and test lines' : 'no source or test lines'
            }
            badge={<AsOfHeadBadge />}
          />
          <StatTile
            metricId="lines_added_effective"
            value={area.linesAdded}
            valueNode={
              <span className="tabular">
                <span title={`${formatInteger(area.linesAdded)} lines added`}>
                  +{formatNumber(area.linesAdded)}
                </span>
                <span className="text-fg-muted"> / </span>
                <span title={`${formatInteger(area.linesDeleted)} lines removed`}>
                  −{formatNumber(area.linesDeleted)}
                </span>
              </span>
            }
            badge={<AllTimeBadge />}
          />
        </ul>
        <p className="text-xs text-fg-muted">
          Contributors, commits and lines cover the whole directory tree over the whole history,
          whatever the date range; bots are left out of the contributor and commit counts.
        </p>
      </section>
    </header>
  );
}
