import { METRIC_REGISTRY, type MetricId } from '@shiplog/core';
import { formatExact, formatMetric } from '../../lib/format';

/**
 * A metric number formatted by its registry unit, in tabular figures, with the exact value in
 * the tooltip. `null` means "no value" and shows an em dash.
 */
export function MetricValue({ metricId, value }: { metricId: MetricId; value: number | null }) {
  const { unit } = METRIC_REGISTRY[metricId];
  const text = formatMetric(value, unit);
  return (
    <span
      className="tabular"
      title={unit === 'date' || value === null ? undefined : formatExact(value)}
    >
      {text}
    </span>
  );
}
