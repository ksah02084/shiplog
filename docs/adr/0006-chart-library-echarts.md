# 0006 — ECharts as the single chart library

Status: Accepted

## Context
Required charts: weekly stacked bars, single-series bars, an activity heatmap strip, a hierarchical treemap of areas, and 100% horizontal stacked ownership bars — with tooltips, keyboard/aria support, pattern fills for color-vision deficiency, light/dark themes and minimal dependencies. Candidates: Recharts (no solid treemap/heatmap), visx (low-level; many packages; we would build axes, tooltips and treemap interactions ourselves; React 19 peer support has lagged), Nivo (heavy, many packages), Observable Plot (no treemap, less interactive), ECharts.

## Decision
Use Apache ECharts only, imported through `echarts/core` with the minimal set of charts/components and the **SVG renderer**, wrapped in one small client component (`components/charts/chart.tsx`) with pure option builders. No React wrapper package and no second chart library.

## Consequences
- One dependency covers every chart type including treemap drill-down, with built-in `aria` descriptions and `decal` pattern fills.
- Tree-shaken bundle cost is acceptable for client-only chart leaves; pages remain RSC and tables render server-side.
- Theming is done by reading CSS variables into ECharts options at mount and on theme change; builders own all styling rules (UI §2.3).
- Charts are client-rendered; skeletons cover first paint. Server-side SVG rendering is possible later without changing builders.
- Not every visual is an ECharts chart: small, fixed-shape figures (sparklines, the person activity strip, PR kind bars) are plain server-rendered SVG or HTML with a text alternative. They need no client code, and the heatmap and line chart types listed above are only registered if a chart needs them.
