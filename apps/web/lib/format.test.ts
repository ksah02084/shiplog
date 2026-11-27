import { describe, expect, test } from 'vitest';
import {
  formatClock,
  formatDate,
  formatDuration,
  formatExact,
  formatLines,
  formatMetric,
  formatNumber,
  formatPercent,
  formatPeriod,
  formatRangeLabel,
  formatShare,
  formatSurvivingLines,
  formatWeight,
  shortSha,
} from './format';

describe('format', () => {
  test('numbers use separators and go compact from 10,000', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(1234)).toBe('1,234');
    expect(formatNumber(9999)).toBe('9,999');
    expect(formatNumber(12_345)).toBe('12.3K');
    expect(formatNumber(2_500_000)).toBe('2.5M');
  });

  test('percent, exact values and missing values', () => {
    expect(formatPercent(0.456)).toBe('46%');
    expect(formatExact(12345.678)).toBe('12,345.68');
    expect(formatExact(null)).toBe('No value');
    expect(formatMetric(null, 'count')).toBe('—');
  });

  test('metric units', () => {
    expect(formatMetric(0.5, '%')).toBe('50%');
    expect(formatMetric(18.25, 'hours')).toBe('18.3 h');
    expect(formatMetric(30, 'days')).toBe('30 d');
    expect(formatMetric(12, 'weeks')).toBe('12 wk');
    expect(formatMetric(Date.UTC(2026, 2, 2), 'date')).toBe('Mar 2, 2026');
    expect(formatMetric(1500, 'lines')).toBe('1,500');
  });

  test('dates and clock times are UTC', () => {
    expect(formatDate(new Date('2026-03-02T23:30:00Z'))).toBe('Mar 2, 2026');
    expect(formatDate('2026-03-02T00:00:00Z')).toBe('Mar 2, 2026');
    expect(formatClock(new Date('2026-03-02T09:05:59Z'))).toBe('09:05');
  });

  test('durations', () => {
    expect(formatDuration(450)).toBe('0s');
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(125_000)).toBe('2m 05s');
    expect(formatDuration(3_900_000)).toBe('1h 05m');
  });
});

describe('shares, ranges and shas', () => {
  test('a share keeps one decimal below 10% so small owners do not read 0%', () => {
    expect(formatShare(0)).toBe('0%');
    expect(formatShare(0.004)).toBe('0.4%');
    expect(formatShare(0.0003)).toBe('<0.1%');
    expect(formatShare(0.0005)).toBe('0.1%');
    expect(formatShare(0.0949)).toBe('9.5%');
    expect(formatShare(0.1)).toBe('10%');
    expect(formatShare(0.625)).toBe('63%');
    expect(formatShare(1)).toBe('100%');
  });

  test('range labels', () => {
    expect(formatRangeLabel('all')).toBe('All time');
    expect(formatRangeLabel('90d')).toBe('Last 90 days');
    expect(formatRangeLabel('2026-01..2026-03')).toBe('Jan 2026 – Mar 2026');
    expect(formatRangeLabel('nonsense')).toBe('nonsense');
  });

  test('short sha is seven characters', () => {
    expect(shortSha('0123456789abcdef0123456789abcdef01234567')).toBe('0123456');
  });
});

describe('formatLines', () => {
  test('pluralizes and never says 0 lines for a positive fraction', () => {
    expect(formatLines(0.4)).toBe('under 1 line');
    expect(formatLines(0.9)).toBe('1 line');
    expect(formatLines(1)).toBe('1 line');
    expect(formatLines(1234.4)).toBe('1,234 lines');
    expect(formatLines(0)).toBe('0 lines');
  });

  test('an engagement weight always has one decimal', () => {
    expect(formatWeight(1)).toBe('1.0');
    expect(formatWeight(2.34)).toBe('2.3');
    expect(formatWeight(5)).toBe('5.0');
  });

  test('fractions of a line read <1, never 0', () => {
    expect(formatSurvivingLines(0)).toBe('0');
    expect(formatSurvivingLines(0.04)).toBe('<1');
    expect(formatSurvivingLines(0.49)).toBe('<1');
    expect(formatSurvivingLines(0.5)).toBe('1');
    expect(formatSurvivingLines(1234.4)).toBe('1,234');
  });
});

describe('formatRangeLabel with names that are not ranges', () => {
  test('does not find inherited members of the label table', () => {
    expect(formatRangeLabel('constructor')).toBe('constructor');
    expect(formatRangeLabel('__proto__')).toBe('__proto__');
    expect(formatRangeLabel('toString')).toBe('toString');
  });
});

describe('formatPeriod', () => {
  test('joins two dates with an en dash', () => {
    expect(formatPeriod(new Date('2025-09-01T10:00:00Z'), '2026-02-27T00:00:00Z')).toBe(
      'Sep 1, 2025 – Feb 27, 2026',
    );
  });
});
