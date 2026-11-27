import { describe, expect, test } from 'vitest';
import { type ChartTheme, mixColors, readChartTheme, seriesColor, slotClass } from './palette';

const VARIABLES: Record<string, string> = {
  '--fg': ' #18181b ',
  '--fg-muted': '#52525b',
  '--fg-subtle': '#71717a',
  '--border': '#e4e4e7',
  '--border-strong': '#d4d4d8',
  '--surface': '#ffffff',
  '--accent': '#256abf',
  '--warn': '#fab219',
  '--series-1': '#2a78d6',
  '--series-2': '#eb6834',
  '--series-3': '#1baf7a',
  '--series-4': '#eda100',
  '--series-5': '#e87ba4',
  '--series-6': '#008300',
  '--series-7': '#6250d6',
  '--series-other': '#a1a1aa',
};

const style = { getPropertyValue: (name: string) => VARIABLES[name] ?? '', fontFamily: 'Inter' };

describe('readChartTheme', () => {
  test('reads trimmed values for every token and all seven slots', () => {
    const theme = readChartTheme(style);
    expect(theme.fg).toBe('#18181b');
    expect(theme.accent).toBe('#256abf');
    expect(theme.warn).toBe('#fab219');
    expect(theme.series).toHaveLength(7);
    expect(theme.series[6]).toBe('#6250d6');
    expect(theme.other).toBe('#a1a1aa');
    expect(theme.fontFamily).toBe('Inter');
  });
});

describe('seriesColor', () => {
  const theme: ChartTheme = readChartTheme(style);

  test('slots are 1-based and follow the person', () => {
    expect(seriesColor(theme, 1)).toBe('#2a78d6');
    expect(seriesColor(theme, 7)).toBe('#6250d6');
  });

  test('Others, and anything out of range, is neutral gray', () => {
    expect(seriesColor(theme, null)).toBe('#a1a1aa');
    expect(seriesColor(theme, 8)).toBe('#a1a1aa');
    expect(seriesColor(theme, 0)).toBe('#a1a1aa');
  });
});

describe('slotClass', () => {
  test('maps slots to swatch classes and everything else to Others', () => {
    expect(slotClass(1)).toBe('bg-series-1');
    expect(slotClass(7)).toBe('bg-series-7');
    expect(slotClass(null)).toBe('bg-series-other');
    expect(slotClass(8)).toBe('bg-series-other');
  });
});

describe('mixColors', () => {
  test('weights a colour over a base, in hex', () => {
    expect(mixColors('#000000', '#ffffff', 1)).toBe('#000000');
    expect(mixColors('#000000', '#ffffff', 0)).toBe('#ffffff');
    expect(mixColors('#256abf', '#ffffff', 0.5)).toBe('#92b5df');
    expect(mixColors('#fff', '#000', 0.5)).toBe('#808080');
  });

  test('anything that is not a hex colour comes back unchanged', () => {
    expect(mixColors('var(--accent)', '#ffffff', 0.5)).toBe('var(--accent)');
    expect(mixColors('#256abf', 'red', 0.5)).toBe('#256abf');
  });
});
