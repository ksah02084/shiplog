'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useMemo } from 'react';
import { areaPath, repoPath } from '../../lib/urls';
import { type AreasTreemapData, buildAreasTreemap, summarizeTreemap } from './areas-treemap';
import { Chart, type ChartElementEvent, type ChartEnvironment, type ChartEvents } from './chart';

interface AreasTreemapChartProps {
  data: AreasTreemapData;
  owner: string;
  name: string;
  /** Kept on the link so the area page opens in the same range. */
  range: string;
  height?: number;
}

/** The `path` a clicked node carries, or null for anything else. */
function clickedPath(event: ChartElementEvent): string | null {
  const data = event.data;
  if (typeof data === 'object' && data !== null && 'path' in data) {
    return typeof data.path === 'string' ? data.path : null;
  }
  return null;
}

/**
 * Modules treemap. Clicking a tile opens that module's area page (built in Task 13; the link is
 * correct today and the page answers 404 until then). The root module links to the dashboard.
 */
export function AreasTreemapChart({
  data,
  owner,
  name,
  range,
  height = 300,
}: AreasTreemapChartProps) {
  const router = useRouter();
  const buildOption = useCallback(
    ({ theme, reducedMotion, patterns, width }: ChartEnvironment) =>
      buildAreasTreemap(data, theme, { reducedMotion, patterns, width, height }),
    [data, height],
  );
  const events = useMemo<ChartEvents>(
    () => ({
      click: (event) => {
        const path = clickedPath(event);
        if (path === null) return;
        router.push(
          path === '' ? repoPath(owner, name, { range }) : areaPath(owner, name, path, { range }),
        );
      },
    }),
    [router, owner, name, range],
  );
  return (
    <Chart
      buildOption={buildOption}
      height={height}
      ariaLabel={summarizeTreemap(data)}
      onEvents={events}
    />
  );
}
