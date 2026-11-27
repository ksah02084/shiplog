// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadEcharts } from './echarts';
import { WeeklyBarsChart } from './weekly-bars-chart';

// No mocks here: the real ECharts core, the components registered in ./echarts and the real SVG
// renderer draw the real weekly-bars option. A missing registration (grid, legend, tooltip, aria,
// bar series, renderer) makes ECharts throw or draw nothing, which is what this catches.

const VARIABLES: Record<string, string> = {
  '--fg': '#18181b',
  '--fg-muted': '#52525b',
  '--fg-subtle': '#71717a',
  '--border': '#e4e4e7',
  '--border-strong': '#d4d4d8',
  '--surface': '#ffffff',
  '--accent': '#256abf',
  '--series-1': '#2a78d6',
  '--series-2': '#eb6834',
  '--series-other': '#a1a1aa',
};

const data = {
  metric: 'prs' as const,
  weeks: ['2026-02-23', '2026-03-02', '2026-03-09'],
  series: [
    { key: '1', name: 'Ada', slot: 1, values: [2, 3, 1] },
    { key: '2', name: 'Grace', slot: 2, values: [1, 0, 4] },
    { key: 'others', name: 'Others', slot: null, values: [0, 2, 0] },
  ],
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  for (const [name, value] of Object.entries(VARIABLES)) {
    document.documentElement.style.setProperty(name, value);
  }
  // jsdom has no canvas; ECharts only needs a text measurer.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '',
    measureText: (text: string) => ({ width: text.length * 7 }),
  } as unknown as CanvasRenderingContext2D);
  // jsdom has no layout: give ECharts a size to draw into.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(280);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Chart with the real ECharts SVG renderer', () => {
  test('registers everything the weekly bars need and draws them', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<WeeklyBarsChart data={data} />);
    await act(async () => {
      await loadEcharts();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(container.querySelector('svg'), 'an <svg> was rendered').toBeTruthy();
    const html = container.innerHTML;
    // The series colours reached the drawn bars.
    expect(html).toContain('#2a78d6');
    expect(html).toContain('#eb6834');
    expect(html).toContain('#a1a1aa');
    // Legend entries and axis labels are drawn as text.
    for (const label of ['Ada', 'Grace', 'Others', 'Mar 2']) expect(html).toContain(label);
    // ECharts reports unregistered components through console.error.
    expect(errors).not.toHaveBeenCalled();
  });

  test('the tooltip and aria components are available for the keyboard path', async () => {
    const echarts = await loadEcharts();
    const element = document.createElement('div');
    const chart = echarts.init(element, null, { renderer: 'svg', width: 640, height: 280 });
    chart.setOption({
      aria: { enabled: true },
      tooltip: { trigger: 'axis' },
      legend: {},
      grid: {},
      xAxis: { type: 'category', data: ['a', 'b'] },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', data: [1, 2] }],
    });
    expect(() =>
      chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 1 }),
    ).not.toThrow();
    chart.dispose();
  });
});
