import { METRIC_REGISTRY, type MetricId } from '@shiplog/core';
import { methodologyPath } from '../../lib/urls';
import { HowComputedSheet } from './how-computed-sheet';

/**
 * "How is this computed" drawer for a registry metric. Server component: it looks the metric up
 * and hands plain strings to the client drawer.
 */
export function HowComputed({ metricId, compact }: { metricId: MetricId; compact?: boolean }) {
  const metric = METRIC_REGISTRY[metricId];
  return (
    <HowComputedSheet
      label={metric.label}
      short={metric.short}
      href={methodologyPath(metric.docAnchor)}
      compact={compact ?? false}
    />
  );
}
