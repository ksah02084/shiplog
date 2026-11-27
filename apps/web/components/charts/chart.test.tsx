// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const echarts = vi.hoisted(() => {
  const instance = {
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    dispatchAction: vi.fn(),
    getOption: vi.fn(() => ({ series: [{ data: [1, 2, 3, 4] }] })),
  };
  return { instance, init: vi.fn(() => instance) };
});
vi.mock('./echarts', () => ({ loadEcharts: () => Promise.resolve({ init: echarts.init }) }));

import { Chart } from './chart';

const VARIABLES: Record<string, string> = {
  '--fg': '#111111',
  '--surface': '#ffffff',
  '--series-1': '#2a78d6',
};

let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion') && reducedMotion,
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
  const root = document.documentElement;
  for (const [name, value] of Object.entries(VARIABLES)) root.style.setProperty(name, value);
  echarts.init.mockClear();
  for (const fn of Object.values(echarts.instance)) fn.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('Chart', () => {
  test('initialises ECharts with the SVG renderer and an accessible name', async () => {
    const { getByRole } = render(
      <Chart buildOption={() => ({})} height={240} ariaLabel="Weekly activity summary" />,
    );
    await flush();
    expect(echarts.init).toHaveBeenCalledWith(expect.any(HTMLElement), null, { renderer: 'svg' });
    const element = getByRole('img', { name: 'Weekly activity summary' });
    expect(element.style.height).toBe('240px');
  });

  test('builds the option from the CSS-variable theme and reduced-motion setting', async () => {
    reducedMotion = true;
    const buildOption = vi.fn((_environment: unknown) => ({ animation: false }));
    render(<Chart buildOption={buildOption} height={200} ariaLabel="x" />);
    await flush();
    expect(echarts.instance.setOption).toHaveBeenCalledWith({ animation: false }, true);
    const environment = buildOption.mock.calls[0]?.[0] as unknown as {
      theme: { fg: string; surface: string; series: string[] };
      reducedMotion: boolean;
    };
    expect(environment.reducedMotion).toBe(true);
    expect(environment.theme.fg).toBe('#111111');
    expect(environment.theme.series[0]).toBe('#2a78d6');
  });

  test('re-reads the theme when data-theme changes', async () => {
    const buildOption = vi.fn((_environment: unknown) => ({}));
    render(<Chart buildOption={buildOption} height={200} ariaLabel="x" />);
    await flush();
    const before = echarts.instance.setOption.mock.calls.length;
    document.documentElement.style.setProperty('--fg', '#eeeeee');
    document.documentElement.setAttribute('data-theme', 'dark');
    await flush();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(echarts.instance.setOption.mock.calls.length).toBeGreaterThan(before);
    const last = buildOption.mock.calls.at(-1)?.[0] as unknown as { theme: { fg: string } };
    expect(last.theme.fg).toBe('#eeeeee');
    document.documentElement.removeAttribute('data-theme');
  });

  test('disposes the chart on unmount', async () => {
    const { unmount } = render(<Chart buildOption={() => ({})} height={200} ariaLabel="x" />);
    await flush();
    unmount();
    expect(echarts.instance.dispose).toHaveBeenCalled();
  });

  test('forwards events to the handlers and detaches them on unmount', async () => {
    const click = vi.fn();
    const legendselectchanged = vi.fn();
    const { unmount } = render(
      <Chart
        buildOption={() => ({})}
        height={200}
        ariaLabel="x"
        onEvents={{ click, legendselectchanged }}
      />,
    );
    await flush();
    expect(echarts.instance.on).toHaveBeenCalledWith('click', click);
    expect(echarts.instance.on).toHaveBeenCalledWith('legendselectchanged', legendselectchanged);
    unmount();
    expect(echarts.instance.off).toHaveBeenCalledWith('click', click);
    expect(echarts.instance.off).toHaveBeenCalledWith('legendselectchanged', legendselectchanged);
  });
});

describe('Chart keyboard tooltip', () => {
  async function focusedChart() {
    const user = userEvent.setup();
    const view = render(<Chart buildOption={() => ({})} height={200} ariaLabel="Weekly" />);
    await flush();
    await user.tab();
    expect(document.activeElement).toBe(view.getByRole('img', { name: 'Weekly' }));
    echarts.instance.dispatchAction.mockClear();
    return user;
  }

  const shown = (dataIndex: number) => ({ type: 'showTip', seriesIndex: 0, dataIndex });

  test('is reachable with Tab and the arrow keys step through the data points', async () => {
    const user = await focusedChart();
    await user.keyboard('{ArrowRight}');
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith(shown(0));
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith(shown(2));
    await user.keyboard('{ArrowLeft}');
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith(shown(1));
  });

  test('stops at the ends; Home and End jump', async () => {
    const user = await focusedChart();
    await user.keyboard('{End}');
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith(shown(3));
    await user.keyboard('{ArrowRight}');
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith(shown(3));
    await user.keyboard('{Home}{ArrowLeft}');
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith(shown(0));
  });

  test('ArrowLeft from nowhere starts at the last point', async () => {
    const user = await focusedChart();
    await user.keyboard('{ArrowLeft}');
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith(shown(3));
  });

  test('Escape and leaving the chart hide the tip', async () => {
    const user = await focusedChart();
    await user.keyboard('{ArrowRight}{Escape}');
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith({ type: 'hideTip' });
    await user.keyboard('{ArrowRight}');
    await user.tab();
    expect(echarts.instance.dispatchAction).toHaveBeenLastCalledWith({ type: 'hideTip' });
  });

  test('other keys are left alone', async () => {
    const user = await focusedChart();
    await user.keyboard('a{Enter}');
    expect(echarts.instance.dispatchAction).not.toHaveBeenCalled();
  });
});
