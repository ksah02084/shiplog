import { METRIC_REGISTRY, type MetricId } from '@shiplog/core';
import type { ReactNode } from 'react';
import { HowComputed } from '../data/how-computed';
import { MetricValue } from '../data/metric-value';

interface FactProps {
  metricId: MetricId;
  /** The number, or null for "no value" (an em dash). */
  value?: number | null;
  /** Replaces the formatted value (a share, two numbers). */
  node?: ReactNode;
  /** A badge saying how the range treats this figure (as of HEAD, all time). */
  badge?: ReactNode;
  /** A line of context under the value. */
  detail?: ReactNode;
  /** The proof card's larger figure. */
  large?: boolean;
}

/**
 * One labelled figure of an impact card: registry label, value in its registry unit, a badge when
 * the figure ignores the date range, and its "how is this computed" drawer. A `dl` entry.
 */
export function Fact({ metricId, value = null, node, badge, detail, large = false }: FactProps) {
  const { label } = METRIC_REGISTRY[metricId];
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="flex items-center gap-1 text-xs font-medium text-fg-muted">
        {label}
        <HowComputed metricId={metricId} compact />
      </dt>
      <dd
        className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 font-semibold tracking-tight tabular ${large ? 'text-3xl print:text-2xl' : 'text-xl'}`}
      >
        {node ?? <MetricValue metricId={metricId} value={value} />}
        {badge}
      </dd>
      {detail ? <dd className="text-xs text-fg-muted">{detail}</dd> : null}
    </div>
  );
}

/** A titled list of evidence items under a card's facts; every item is a link or carries one. */
export function Evidence({
  title,
  badge,
  children,
  empty,
}: {
  title: string;
  /** How the range treats this list (all time, as of HEAD). */
  badge?: ReactNode;
  children: ReactNode;
  /** Shown instead of the list when there is no evidence. */
  empty?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3">
      <h4 className="flex flex-wrap items-center gap-2 text-xs font-medium text-fg-muted">
        {title}
        {badge}
      </h4>
      {children ?? (empty ? <p className="text-fg-muted">{empty}</p> : null)}
    </div>
  );
}
