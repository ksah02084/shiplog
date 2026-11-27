import type { AreaDetail } from '@shiplog/db/read';
import Link from 'next/link';
import { toAreaWeeklyBarsData } from '../../lib/area-view';
import { formatRangeLabel } from '../../lib/format';
import { areaPath } from '../../lib/urls';
import { ChartCard } from '../charts/chart-card';
import { bucketWeeklyData, WEEKLY_METRIC_LABELS } from '../charts/weekly-bars';
import { WeeklyBarsChart } from '../charts/weekly-bars-chart';
import { WeeklyBarsTable } from '../charts/weekly-bars-table';
import { AreaLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';

const METRIC_IDS = {
  prs: 'prs_merged',
  commits: 'commits',
  lines: 'lines_added_effective',
} as const;

const METRICS = ['prs', 'commits', 'lines'] as const;

/**
 * Weekly activity of the directory (UI 4.6): stacked by the run's top people, Others in gray, the
 * measure in the URL. A directory without weekly rows of its own (DATA_MODEL 7) shows its module's
 * series and says so.
 */
export function AreaActivity({
  owner,
  name,
  detail,
  range,
  sort,
  dir,
}: {
  owner: string;
  name: string;
  detail: Pick<AreaDetail, 'area' | 'activity'>;
  range: string;
  sort: string | undefined;
  dir: string | undefined;
}) {
  const { activity, area } = detail;
  const metric = activity.metric;
  const data = bucketWeeklyData(toAreaWeeklyBarsData(activity));
  const hasData = data.weeks.length > 0 && data.series.length > 0;
  return (
    <section aria-labelledby="area-activity-heading" className="flex flex-col gap-4">
      <h2 id="area-activity-heading" className="text-base font-semibold">
        Activity
      </h2>
      <ChartCard
        title={`${WEEKLY_METRIC_LABELS[metric]} per ${data.granularity === 'month' ? 'month' : 'week'} · ${formatRangeLabel(range)}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <nav aria-label="Activity measure" className="flex gap-1">
              {METRICS.map((option) => (
                <Link
                  key={option}
                  href={`${areaPath(owner, name, area.path, { range, metric: option, sort, dir })}#area-activity-heading`}
                  aria-current={option === metric ? 'true' : undefined}
                  prefetch={false}
                  className={`inline-flex min-h-[24px] items-center rounded-md px-2 text-xs no-underline ${
                    option === metric
                      ? 'border border-border-strong bg-bg font-semibold text-fg'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {WEEKLY_METRIC_LABELS[option]}
                </Link>
              ))}
            </nav>
            <HowComputed metricId={METRIC_IDS[metric]} />
          </div>
        }
        chart={
          hasData ? (
            <WeeklyBarsChart data={data} />
          ) : (
            <p className="py-8 text-center text-fg-muted">No activity in this range.</p>
          )
        }
        footer={
          <div className="flex flex-col gap-1 text-xs text-fg-muted">
            {activity.source.kind === 'module' ? (
              <p>
                Directories this deep have no weekly series of their own, so this is the series of
                their module,{' '}
                <AreaLink owner={owner} name={name} path={activity.source.path} range={range}>
                  {activity.source.path === '' ? 'the repository root' : activity.source.path}
                </AreaLink>
                .
              </p>
            ) : null}
            {hasData ? (
              <p>
                Bars are stacked by credited person
                {metric === 'lines'
                  ? ''
                  : ', so a commit or PR credited to several people appears in each of their segments'}
                {data.granularity === 'month'
                  ? '; the history is long, so weeks are added up by month'
                  : ''}
                . Bots are left out.
              </p>
            ) : null}
          </div>
        }
        table={
          hasData ? (
            <WeeklyBarsTable data={data} />
          ) : (
            <p className="py-8 text-center text-fg-muted">No activity in this range.</p>
          )
        }
      />
    </section>
  );
}
