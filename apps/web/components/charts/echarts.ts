import type { EChartsType } from 'echarts/core';

// ECharts through `echarts/core` with only what the app draws, and the SVG renderer (ADR 0006).
// Loaded on demand so pages without charts never download it. Later chart types (heatmap, line)
// are added to `echarts-install.ts` when their pages arrive.

type Core = typeof import('echarts/core');

let loading: Promise<Core> | undefined;

/** Loads ECharts core and the features of `echarts-install.ts` on first use. */
export function loadEcharts(): Promise<Core> {
  loading ??= (async () => {
    const [core] = await Promise.all([import('echarts/core'), import('./echarts-install')]);
    return core;
  })();
  return loading;
}

export type { EChartsType };
