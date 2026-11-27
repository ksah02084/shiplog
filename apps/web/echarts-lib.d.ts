// ECharts ships no declarations for its per-feature install modules.
declare module 'echarts/lib/renderer/installSVGRenderer.js' {
  export function install(registers: unknown): void;
}
