import { describe, expect, test } from 'vitest';
import { pollDelay } from './poll-delay';

describe('pollDelay', () => {
  test('polls every 2 s and backs off to 5 s after a minute', () => {
    expect(pollDelay(0)).toBe(2000);
    expect(pollDelay(59_999)).toBe(2000);
    expect(pollDelay(60_000)).toBe(5000);
    expect(pollDelay(600_000)).toBe(5000);
  });

  test('while paused it polls every 30 s', () => {
    expect(pollDelay(0, 10_000_000, 0)).toBe(30_000);
    expect(pollDelay(120_000, 10_000_000, 120_000)).toBe(30_000);
  });

  test('while paused it polls at the resume time when that is sooner', () => {
    expect(pollDelay(0, 12_000, 0)).toBe(12_000);
    expect(pollDelay(0, 100, 0)).toBe(500);
  });

  test('a resume time that has passed means normal polling', () => {
    expect(pollDelay(0, 1000, 5000)).toBe(2000);
    expect(pollDelay(90_000, 1000, 5000)).toBe(5000);
  });
});
