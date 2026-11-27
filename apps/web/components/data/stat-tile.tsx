import type { MetricId } from '@shiplog/core';
import { METRIC_REGISTRY } from '@shiplog/core';
import type { ReactNode } from 'react';
import { formatInteger } from '../../lib/format';
import { Sparkline } from '../charts/sparkline-svg';
import { HowComputed } from './how-computed';
import { MetricValue } from './metric-value';

export interface StatTileProps {
  metricId: MetricId;
  value: number;
  /** Replaces the formatted `value` when the tile shows two numbers (lines added and removed). */
  valueNode?: ReactNode;
  /** Secondary line under the number. */
  detail?: ReactNode;
  /** Weekly values for the sparkline; omitted for snapshots and all-time figures. */
  series?: readonly number[];
  seriesNoun?: string;
  /** A badge (as of HEAD, all time) shown where the sparkline would be; without a series or a badge the tile has no such slot. */
  badge?: ReactNode;
}

/**
 * A labelled figure with a "how is this computed" drawer and, where the figure is a weekly
 * series, a server-drawn sparkline (UI 4.3 facts row, UI 4.5 key figures). The label and the
 * drawer come from the metric registry.
 */
export function StatTile({
  metricId,
  value,
  valueNode,
  detail,
  series,
  seriesNoun,
  badge,
}: StatTileProps) {
  const { label } = METRIC_REGISTRY[metricId];
  const peak = series ? Math.max(0, ...series) : 0;
  return (
    <li className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-fg-muted">{label}</h3>
        <HowComputed metricId={metricId} compact />
      </div>
      <p className={`font-semibold tracking-tight ${valueNode ? 'text-xl leading-8' : 'text-2xl'}`}>
        {valueNode ?? <MetricValue metricId={metricId} value={value} />}
      </p>
      <p className="min-h-4 text-xs text-fg-muted tabular">{detail}</p>
      {series ? (
        <Sparkline
          values={series}
          label={`${seriesNoun ?? label} per week over ${series.length} weeks, busiest week ${formatInteger(peak)}`}
        />
      ) : badge ? (
        <div className="flex h-8 items-end">{badge}</div>
      ) : null}
    </li>
  );
}
