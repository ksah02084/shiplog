import type { RepoDashboard } from '@shiplog/db/read';
import { formatInteger, formatNumber, formatWeekRange } from '../../lib/format';
import { StatTile as Tile } from '../data/stat-tile';
import { AsOfHeadBadge } from '../ui/badge';

/**
 * The facts row (UI 4.3): plain labelled numbers with a sparkline and a "how is this computed"
 * drawer each. Modules at risk is a HEAD snapshot and always carries the badge.
 */
export function FactsRow({ dashboard }: { dashboard: RepoDashboard }) {
  const { facts, sparklines, range } = dashboard;
  return (
    <section aria-labelledby="facts-heading" className="flex flex-col gap-2">
      <h2 id="facts-heading" className="sr-only">
        Key figures
      </h2>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        <Tile
          metricId="contributors"
          value={facts.contributors}
          series={sparklines.contributors}
          seriesNoun="Active contributors"
        />
        <Tile
          metricId="prs_merged"
          value={facts.prsMerged}
          series={sparklines.prs}
          seriesNoun="Merged PRs"
        />
        <Tile metricId="commits" value={facts.commits} series={sparklines.commits} />
        <Tile
          metricId="lines_added_effective"
          value={facts.linesAdded}
          valueNode={
            <span className="tabular">
              <span title={`${formatInteger(facts.linesAdded)} lines added`}>
                +{formatNumber(facts.linesAdded)}
              </span>
              <span className="text-fg-muted"> / </span>
              <span title={`${formatInteger(facts.linesDeleted)} lines removed`}>
                −{formatNumber(facts.linesDeleted)}
              </span>
            </span>
          }
          series={sparklines.lines}
          seriesNoun="Effective lines added"
        />
        <Tile
          metricId="modules_at_risk"
          value={facts.modulesAtRisk}
          detail={`of ${formatInteger(facts.modulesCount)} modules`}
          badge={<AsOfHeadBadge />}
        />
      </ul>
      <p className="text-xs text-fg-muted">
        {range
          ? `Figures cover the weeks of ${formatWeekRange(range.fromWeek, range.toWeek)}. `
          : ''}
        Modules at risk is a snapshot of the code at HEAD. Bots are left out. Sparklines show weekly
        values up to the week before the analysis finished, which is incomplete.
      </p>
    </section>
  );
}
