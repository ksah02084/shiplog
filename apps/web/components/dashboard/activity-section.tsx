import type { RepoDashboard } from '@shiplog/db/read';
import Link from 'next/link';
import { toWeeklyBarsData } from '../../lib/dashboard-view';
import { formatRangeLabel } from '../../lib/format';
import { repoPath } from '../../lib/urls';
import { WEEKLY_METRICS, type WeeklyMetricParam } from '../../lib/view-params';
import { ChartCard } from '../charts/chart-card';
import { bucketWeeklyData, WEEKLY_METRIC_LABELS } from '../charts/weekly-bars';
import { WeeklyBarsChart } from '../charts/weekly-bars-chart';
import { WeeklyBarsTable } from '../charts/weekly-bars-table';
import { HowComputed } from '../data/how-computed';

const METRIC_IDS = {
  prs: 'prs_merged',
  commits: 'commits',
  lines: 'lines_added_effective',
} as const;

interface ActivitySectionProps {
  owner: string;
  name: string;
  dashboard: RepoDashboard;
  /** Extra view parameters the metric links keep. */
  sort: string | undefined;
  dir: string | undefined;
}

/** Weekly activity (UI 4.3 item 3): stacked by the run's top people, Others in gray, `metric` in the URL. */
export function ActivitySection({ owner, name, dashboard, sort, dir }: ActivitySectionProps) {
  const range = dashboard.range?.param ?? 'all';
  const metric = dashboard.activity.metric;
  // Long histories are drawn by month: the chart and its table alternative share the same data.
  const data = bucketWeeklyData(toWeeklyBarsData(dashboard));
  const hasData = data.weeks.length > 0 && data.series.length > 0;

  return (
    <section aria-labelledby="activity-heading" className="flex flex-col gap-4">
      <h2 id="activity-heading" className="text-base font-semibold">
        Activity
      </h2>
      <ChartCard
        title={`${WEEKLY_METRIC_LABELS[metric]} per ${data.granularity === 'month' ? 'month' : 'week'} · ${formatRangeLabel(range)}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <nav aria-label="Activity measure" className="flex gap-1">
              {WEEKLY_METRICS.map((option: WeeklyMetricParam) => (
                <Link
                  key={option}
                  href={repoPath(owner, name, { range, metric: option, sort, dir })}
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
          hasData ? (
            <p className="text-xs text-fg-muted">
              Bars are stacked by credited person
              {metric === 'lines'
                ? ''
                : ', so a commit or PR credited to several people appears in each of their segments'}
              {data.granularity === 'month'
                ? '; the history is long, so weeks are added up by month'
                : ''}
              . Bots are left out.
            </p>
          ) : null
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
