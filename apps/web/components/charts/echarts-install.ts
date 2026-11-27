// Registers exactly what the app draws, through ECharts' per-feature install modules, so that the
// radar, pie, gauge, sankey and other chart families (and the canvas renderer) are never bundled.
// Importing `echarts/charts` or `echarts/components` pulls the whole barrel into the chunk; the
// `lib/...` modules below register one feature each as a side effect. Loaded lazily by
// `loadEcharts`, so pages without charts download none of it (ADR 0006).
import { use } from 'echarts/core';
import 'echarts/lib/chart/bar';
import 'echarts/lib/chart/treemap';
import 'echarts/lib/component/aria';
import 'echarts/lib/component/grid';
import 'echarts/lib/component/legendScroll';
import 'echarts/lib/component/tooltip';
import { install as installSvgRenderer } from 'echarts/lib/renderer/installSVGRenderer.js';

use(installSvgRenderer);
