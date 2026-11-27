'use client';

import type { EChartsCoreOption } from 'echarts/core';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { type EChartsType, loadEcharts } from './echarts';
import { type ChartTheme, readChartTheme } from './palette';

export interface ChartSettings {
  theme: ChartTheme;
  /** `prefers-reduced-motion: reduce`. */
  reducedMotion: boolean;
  /** Forced colours are active: draw pattern fills too. */
  patterns: boolean;
}

/** What builders receive: the document's settings and the chart's current pixel width. */
export interface ChartEnvironment extends ChartSettings {
  /** Width of the chart container in pixels; 0 before it is measured. */
  width: number;
}

/**
 * Reads the chart environment from the document and keeps it current: the CSS-variable theme
 * (re-read when `data-theme` changes or the system scheme flips), reduced motion and forced
 * colours. `null` until mounted.
 */
export function useChartEnvironment(): ChartSettings | null {
  const [environment, setEnvironment] = useState<ChartSettings | null>(null);

  useEffect(() => {
    const read = () => {
      const root = document.documentElement;
      const style = getComputedStyle(root);
      setEnvironment({
        theme: readChartTheme({
          getPropertyValue: (name) => style.getPropertyValue(name),
          fontFamily: style.fontFamily,
        }),
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        patterns: matchMedia('(forced-colors: active)').matches,
      });
    };
    read();

    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    const queries = [
      '(prefers-color-scheme: dark)',
      '(prefers-reduced-motion: reduce)',
      '(forced-colors: active)',
    ].map((query) => matchMedia(query));
    for (const query of queries) query.addEventListener('change', read);
    return () => {
      observer.disconnect();
      for (const query of queries) query.removeEventListener('change', read);
    };
  }, []);

  return environment;
}

/** Payload of mouse-style events on a drawn element (a bar, a legend item). */
export interface ChartElementEvent {
  componentType: string;
  seriesName?: string;
  name?: string;
  dataIndex?: number;
  value?: unknown;
  /** The data item that was hit, as passed to the series (for example a treemap node). */
  data?: unknown;
}

/** Payload of the legend events. */
export interface ChartLegendEvent {
  /** The legend item that was toggled. */
  name: string;
  /** Visibility of every legend item after the change. */
  selected: Record<string, boolean>;
}

/** The ECharts events the wrapper forwards; a handler per event name, all optional. */
export interface ChartEvents {
  click?: (event: ChartElementEvent) => void;
  mouseover?: (event: ChartElementEvent) => void;
  mouseout?: (event: ChartElementEvent) => void;
  legendselectchanged?: (event: ChartLegendEvent) => void;
  legendselected?: (event: ChartLegendEvent) => void;
  legendunselected?: (event: ChartLegendEvent) => void;
}

type EventName = keyof ChartEvents;
// ECharts hands the handler whatever payload the event carries; `ChartEvents` types each one.
type AnyHandler = (...args: unknown[]) => void;

/** Number of points in the first series of the drawn option (what the arrow keys walk through). */
function pointCount(chart: EChartsType): number {
  const { series } = chart.getOption() as { series?: { data?: unknown[] }[] };
  const data = series?.[0]?.data;
  return Array.isArray(data) ? data.length : 0;
}

interface ChartProps {
  /** Builds the ECharts option for the current theme; pure (see `buildWeeklyBars`). */
  buildOption: (environment: ChartEnvironment) => EChartsCoreOption;
  /** Pixel height; the width follows the container. The only inline style the app uses. */
  height: number;
  /** Accessible name; the chart's table alternative carries the data. */
  ariaLabel: string;
  /** Handlers for chart events; memoize the object to avoid re-attaching on every render. */
  onEvents?: ChartEvents;
}

/**
 * The one ECharts wrapper (UI 2.1): SVG renderer, resize with the container, dispose on unmount,
 * theme from CSS variables, animation off under `prefers-reduced-motion`.
 */
export function Chart({ buildOption, height, ariaLabel, onEvents }: ChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const hintId = useId();
  // The data point the keyboard is on, or null when the tooltip is hidden.
  const activeIndex = useRef<number | null>(null);
  const [chart, setChart] = useState<EChartsType | null>(null);
  const [width, setWidth] = useState(0);
  const environment = useChartEnvironment();

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let instance: EChartsType | undefined;
    let observer: ResizeObserver | undefined;
    let cancelled = false;

    loadEcharts()
      .then((echarts) => {
        if (cancelled) return;
        instance = echarts.init(container, null, { renderer: 'svg' });
        observer = new ResizeObserver(() => {
          instance?.resize();
          setWidth(container.clientWidth);
        });
        observer.observe(container);
        setWidth(container.clientWidth);
        setChart(instance);
      })
      .catch(() => {
        // The chart chunk failed to load; the Table view of the same data still works.
      });

    return () => {
      cancelled = true;
      observer?.disconnect();
      instance?.dispose();
      setChart(null);
    };
  }, []);

  useEffect(() => {
    if (chart && environment) chart.setOption(buildOption({ ...environment, width }), true);
  }, [chart, environment, buildOption, width]);

  useEffect(() => {
    if (!chart || !onEvents) return;
    const attached = Object.entries(onEvents) as unknown as [EventName, AnyHandler | undefined][];
    for (const [name, handler] of attached) if (handler) chart.on(name, handler);
    return () => {
      for (const [name, handler] of attached) if (handler) chart.off(name, handler);
    };
  }, [chart, onEvents]);

  // Tooltips otherwise need a pointer (UI 2.3): Left/Right/Home/End step through the points,
  // Escape or leaving the chart hides the tip. The table view stays the full alternative.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!chart) return;
    const count = pointCount(chart);
    const current = activeIndex.current;
    let next: number | null;
    switch (event.key) {
      case 'ArrowRight':
        next = current === null ? 0 : Math.min(current + 1, count - 1);
        break;
      case 'ArrowLeft':
        next = current === null ? count - 1 : Math.max(current - 1, 0);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      case 'Escape':
        next = null;
        break;
      default:
        return;
    }
    if (count === 0) return;
    event.preventDefault();
    activeIndex.current = next;
    if (next === null) chart.dispatchAction({ type: 'hideTip' });
    else chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: next });
  };

  const onBlur = () => {
    activeIndex.current = null;
    chart?.dispatchAction({ type: 'hideTip' });
  };

  return (
    <>
      <span id={hintId} className="sr-only">
        Use the left and right arrow keys to read values. The table view lists all of them.
      </span>
      <div
        ref={containerRef}
        role="img"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so the arrow keys can show tooltips
        tabIndex={0}
        aria-label={ariaLabel}
        aria-describedby={hintId}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        style={{ height }}
        className="w-full"
      />
    </>
  );
}
