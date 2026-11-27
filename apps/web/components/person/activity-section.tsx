import type { PersonMetric, PersonOverview } from '@shiplog/db/read';
import { ChevronDown } from 'lucide-react';
import Link from 'next/link';
import { formatRangeLabel } from '../../lib/format';
import { PERSON_METRIC_VALUES } from '../../lib/person-params';
import { PERSON_METRIC_LABELS, toPersonBarsData } from '../../lib/person-view';
import { personPath } from '../../lib/urls';
import { ChartCard } from '../charts/chart-card';
import { bucketWeeklyData } from '../charts/weekly-bars';
import { WeeklyBarsChart } from '../charts/weekly-bars-chart';
import { WeeklyBarsTable } from '../charts/weekly-bars-table';
import { HowComputed } from '../data/how-computed';

const METRIC_IDS = {
  prs: 'prs_merged',
  commits: 'commits',
  reviews: 'reviews_substantive',
} as const;

function MeasureLink({
  option,
  current,
  href,
}: {
  option: PersonMetric;
  current: PersonMetric;
  href: string;
}) {
  return (
    <Link
      href={href}
      aria-current={option === current ? 'true' : undefined}
      prefetch={false}
      className={`inline-flex min-h-[24px] items-center whitespace-nowrap rounded-md px-2 text-xs no-underline ${
        option === current
          ? 'border border-border-strong bg-bg font-semibold text-fg'
          : 'text-fg-muted hover:text-fg'
      }`}
    >
      {PERSON_METRIC_LABELS[option]}
    </Link>
  );
}

interface PersonActivityProps {
  owner: string;
  name: string;
  identity: string;
  displayName: string;
  overview: PersonOverview;
  metric: PersonMetric;
  range: string;
}

/**
 * The person's activity chart (UI 4.5, 2.4): one series in the accent colour, weeks (months for a
 * long history), the measure in the URL (`metric`). Quiet weeks are empty bars; the table view
 * lists the same periods.
 */
export function PersonActivity({
  owner,
  name,
  identity,
  displayName,
  overview,
  metric,
  range,
}: PersonActivityProps) {
  const data = bucketWeeklyData(toPersonBarsData(overview, metric, displayName));
  const total = data.series[0]?.values.reduce((sum, value) => sum + value, 0) ?? 0;
  const hasData = data.weeks.length > 0 && total > 0;
  const empty = (
    <p className="py-8 text-center text-fg-muted">
      No {PERSON_METRIC_LABELS[metric].toLowerCase()} in this range
      {metric === 'prs' ? '. Try another measure.' : '.'}
    </p>
  );
  return (
    <section aria-labelledby="activity-heading" className="flex flex-col gap-4">
      <h2 id="activity-heading" className="text-base font-semibold">
        Activity
      </h2>
      <ChartCard
        title={`${PERSON_METRIC_LABELS[metric]} per ${data.granularity === 'month' ? 'month' : 'week'} · ${formatRangeLabel(range)}`}
        action={
          <div className="flex items-center gap-2">
            <nav aria-label="Activity measure" className="hidden gap-1 md:flex">
              {PERSON_METRIC_VALUES.map((option) => (
                <MeasureLink
                  key={option}
                  option={option}
                  current={metric}
                  href={personPath(owner, name, identity, { range, metric: option })}
                />
              ))}
            </nav>
            <details className="relative md:hidden">
              <summary className="inline-flex min-h-[24px] cursor-pointer items-center gap-1 rounded-md border border-border-strong bg-bg px-2 text-xs font-semibold">
                {PERSON_METRIC_LABELS[metric]}
                <ChevronDown className="size-3" aria-hidden="true" />
              </summary>
              <nav
                aria-label="Activity measure"
                className="absolute right-0 z-10 mt-1 flex w-max flex-col gap-0.5 rounded-md border border-border bg-surface p-1"
              >
                {PERSON_METRIC_VALUES.map((option) => (
                  <MeasureLink
                    key={option}
                    option={option}
                    current={metric}
                    href={personPath(owner, name, identity, { range, metric: option })}
                  />
                ))}
              </nav>
            </details>
            <HowComputed metricId={METRIC_IDS[metric]} />
          </div>
        }
        chart={hasData ? <WeeklyBarsChart data={data} height={240} /> : empty}
        footer={
          hasData && data.granularity === 'month' ? (
            <p className="text-xs text-fg-muted">
              The history is long, so weeks are added up by month.
            </p>
          ) : null
        }
        table={hasData ? <WeeklyBarsTable data={data} /> : empty}
      />
    </section>
  );
}
