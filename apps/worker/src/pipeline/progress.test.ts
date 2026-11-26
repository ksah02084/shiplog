import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createProgressReporter } from './progress';

let clock = 0;
const writes: { done: number; label: string }[] = [];
const write = async (p: { done: number; total: number | null; label: string }) => {
  writes.push({ done: p.done, label: p.label });
};
const p = (done: number, label = 'a') => ({ done, total: null, label });

beforeEach(() => {
  vi.useFakeTimers();
  clock = 0;
  writes.length = 0;
});
afterEach(() => vi.useRealTimers());

const reporter = () =>
  createProgressReporter(
    write,
    () => undefined,
    () => clock,
    1000,
  );

test('writes the first update, throttles the rest, and a trailing timer writes the newest', async () => {
  const r = reporter();
  await r.report(p(1));
  clock = 100;
  await r.report(p(2));
  clock = 200;
  await r.report(p(3));
  expect(writes).toEqual([{ done: 1, label: 'a' }]);

  clock = 1000;
  await vi.advanceTimersByTimeAsync(900);
  expect(writes).toEqual([
    { done: 1, label: 'a' },
    { done: 3, label: 'a' },
  ]);
});

test('a changed label is written at once', async () => {
  const r = reporter();
  await r.report(p(1, 'a'));
  clock = 10;
  await r.report(p(1, 'b'));
  expect(writes.map((w) => w.label)).toEqual(['a', 'b']);
});

test('flush writes the held value once and cancels the timer', async () => {
  const r = reporter();
  await r.report(p(1));
  clock = 10;
  await r.report(p(2));
  await r.flush();
  await r.flush();
  await vi.advanceTimersByTimeAsync(5000);
  expect(writes).toEqual([
    { done: 1, label: 'a' },
    { done: 2, label: 'a' },
  ]);
});

test('a write after the interval passes straight through', async () => {
  const r = reporter();
  await r.report(p(1));
  clock = 1500;
  await r.report(p(2));
  expect(writes).toHaveLength(2);
});

test('a failing trailing write goes to the error handler', async () => {
  const errors: unknown[] = [];
  const failing = createProgressReporter(
    async () => {
      throw new Error('db down');
    },
    (e) => errors.push(e),
    () => clock,
    1000,
  );
  await failing.report(p(1)).catch(() => undefined);
  clock = 10;
  await failing.report(p(2));
  await vi.advanceTimersByTimeAsync(2000);
  expect(errors).toHaveLength(1);
});
