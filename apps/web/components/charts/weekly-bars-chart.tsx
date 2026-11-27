'use client';

import { useCallback } from 'react';
import { Chart, type ChartEnvironment, type ChartEvents } from './chart';
import { buildWeeklyBars, summarizeWeekly, type WeeklyBarsData } from './weekly-bars';

/** Weekly stacked-bar chart for a DTO; the builder runs on the client where the theme is known. */
export function WeeklyBarsChart({
  data,
  height = 280,
  onEvents,
}: {
  data: WeeklyBarsData;
  height?: number;
  onEvents?: ChartEvents;
}) {
  const buildOption = useCallback(
    ({ theme, reducedMotion, patterns, width }: ChartEnvironment) =>
      buildWeeklyBars(data, theme, { reducedMotion, patterns, width }),
    [data],
  );
  return (
    <Chart
      buildOption={buildOption}
      height={height}
      ariaLabel={summarizeWeekly(data)}
      onEvents={onEvents}
    />
  );
}
