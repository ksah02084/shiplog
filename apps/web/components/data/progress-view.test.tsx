// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type RunStatusResponse, STAGES } from '../../lib/run-status-schema';

const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('../../app/actions', () => ({ analyzeRepo: vi.fn() }));

import { ProgressView } from './progress-view';

const ID = '01900000-0000-7000-8000-000000000001';

function response(overrides: Partial<RunStatusResponse> = {}): RunStatusResponse {
  return {
    id: ID,
    status: 'running',
    stage: 'scanning_history',
    stages: STAGES.map(({ id }, index) => ({
      id,
      status: index === 0 ? 'done' : index === 1 ? 'running' : 'pending',
      durationMs: index === 0 ? 42_000 : null,
    })),
    progress: { done: 1200, total: 5000, label: 'commits' },
    waitingUntil: null,
    warnings: [],
    error: null,
    redirectTo: null,
    ...overrides,
  };
}

function fetchReturning(body: unknown, status = 200) {
  return vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

beforeEach(() => {
  vi.useFakeTimers();
  replace.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('ProgressView', () => {
  test('lists the seven stages with state, duration and live progress', () => {
    render(<ProgressView owner="acme" name="app" initial={response()} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(7);
    expect(screen.getByText('Fetching the repository')).toBeTruthy();
    expect(screen.getByText(/Done · 42s/)).toBeTruthy();
    expect(screen.getByText('1,200 / 5,000 commits')).toBeTruthy();
    expect(screen.getByText('Analysis in progress')).toBeTruthy();
  });

  test('polls every 2 s and reflects a stage change, announced politely', async () => {
    const fetchMock = fetchReturning(
      response({
        stage: 'aggregating',
        stages: STAGES.map(({ id }, index) => ({
          id,
          status: index < 4 ? 'done' : index === 4 ? 'running' : 'pending',
          durationMs: null,
        })),
        progress: { done: 3, total: 10, label: 'areas' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<ProgressView owner="acme" name="app" initial={response()} />);
    const live = document.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe('Now: Reading commit history.');

    await tick(1999);
    expect(fetchMock).not.toHaveBeenCalled();
    await tick(2);
    expect(fetchMock).toHaveBeenCalledWith(`/api/runs/${ID}`, { cache: 'no-store' });
    expect(live?.textContent).toBe('Now: Computing metrics.');
    expect(screen.getByText('3 / 10 areas')).toBeTruthy();
  });

  test('backs off to 5 s after the first minute', async () => {
    const times: number[] = [];
    const fetchMock = vi.fn().mockImplementation(async () => {
      times.push(Date.now());
      return new Response(JSON.stringify(response()));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<ProgressView owner="acme" name="app" initial={response()} />);
    await tick(80_000);
    const gaps = times.slice(1).map((time, index) => time - (times[index] ?? 0));
    expect(gaps.slice(0, 20).every((gap) => gap === 2000)).toBe(true);
    expect(gaps.at(-1)).toBe(5000);
    expect(gaps.filter((gap) => gap === 5000).length).toBeGreaterThanOrEqual(2);
  });

  test('a ready run is followed to the dashboard and polling stops', async () => {
    const fetchMock = fetchReturning(
      response({ status: 'ready', stage: null, redirectTo: '/r/acme/app' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<ProgressView owner="acme" name="app" initial={response()} />);
    await tick(2100);
    expect(replace).toHaveBeenCalledWith('/r/acme/app');
    await tick(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('a failed run shows the safe message and a retry button', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({
          status: 'failed',
          error: {
            code: 'REPO_NOT_FOUND',
            message: 'We could not find that repository on GitHub.',
          },
        })}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'We could not find that repository on GitHub.',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(document.querySelector('input[name="repo"]')?.getAttribute('value')).toBe('acme/app');
  });

  test('a rate-limit pause shows a paused headline, icon and the resume time in both zones', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({ waitingUntil: '2026-03-02T14:05:00.000Z' })}
      />,
    );
    // The headline replaces "Analysis in progress"; the running stage becomes a paused one.
    expect(screen.getByText('Paused', { selector: 'p' })).toBeTruthy();
    expect(screen.queryByText('Analysis in progress')).toBeNull();
    expect(document.querySelector('p svg.lucide-clock')).toBeTruthy();
    expect(document.querySelector('li[aria-current="step"] svg.lucide-circle-pause')).toBeTruthy();
    expect(screen.getByText('Paused', { selector: 'li span' })).toBeTruthy();
    // After mount the local time comes first, with UTC alongside (the test zone is UTC).
    expect(
      screen.getByText(/Paused until 02:05 PM \(14:05 UTC\) because of the GitHub rate limit/),
    ).toBeTruthy();
  });

  test('a pause during summarizing blames the summary provider, in the text and for screen readers', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({ stage: 'summarizing', waitingUntil: '2026-03-02T14:05:00.000Z' })}
      />,
    );
    expect(
      screen.getByText(
        /Paused until 02:05 PM \(14:05 UTC\) because the summary provider is rate limiting us\. It continues by itself\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/GitHub rate limit/)).toBeNull();
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
      'Paused because the summary provider is rate limited.',
    );
  });

  test('a pause in a GitHub stage keeps the GitHub wording for screen readers', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({ waitingUntil: '2026-03-02T14:05:00.000Z' })}
      />,
    );
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
      'Paused because of a GitHub rate limit.',
    );
  });

  test('while paused it polls every 30 s, not every 2 s', async () => {
    const fetchMock = fetchReturning(response({ waitingUntil: '2099-01-01T14:05:00.000Z' }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({ waitingUntil: '2099-01-01T14:05:00.000Z' })}
      />,
    );
    await tick(29_000);
    expect(fetchMock).not.toHaveBeenCalled();
    await tick(1_100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('while paused it polls at the resume time when that is sooner', async () => {
    const soon = new Date(Date.now() + 7_000).toISOString();
    const fetchMock = fetchReturning(response({ waitingUntil: soon }));
    vi.stubGlobal('fetch', fetchMock);
    render(<ProgressView owner="acme" name="app" initial={response({ waitingUntil: soon })} />);
    await tick(6_900);
    expect(fetchMock).not.toHaveBeenCalled();
    await tick(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('stages that never ran in a failed run read "Not run"', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({
          status: 'failed',
          stage: 'scanning_history',
          stages: STAGES.map(({ id }, index) => ({
            id,
            status: index === 0 ? 'done' : index === 1 ? 'failed' : 'pending',
            durationMs: null,
          })),
          error: { code: 'GIT_FAILED', message: 'Reading the repository history failed.' },
        })}
      />,
    );
    expect(screen.getAllByText('Not run')).toHaveLength(5);
    expect(screen.getByText('Failed', { selector: 'li span' })).toBeTruthy();
    expect(screen.queryByText('Waiting')).toBeNull();
  });

  test('a failure is announced once: the alert panel, not the live region', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({
          status: 'failed',
          error: { code: 'GIT_FAILED', message: 'Reading the repository history failed.' },
        })}
      />,
    );
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  test('a replaced run without a successor says so and links to the repository', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({ status: 'superseded', stage: null, redirectTo: null })}
      />,
    );
    expect(screen.getByText('This analysis was replaced.')).toBeTruthy();
    expect(screen.queryByText(/Analysis complete/)).toBeNull();
    expect(screen.getByRole('link', { name: /Go to acme\/app/ }).getAttribute('href')).toBe(
      '/r/acme/app',
    );
    expect(replace).not.toHaveBeenCalled();
  });

  test('a replaced run with a successor follows it', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({
          status: 'superseded',
          stage: null,
          redirectTo: '/r/acme/app/analyzing?run=other',
        })}
      />,
    );
    expect(replace).toHaveBeenCalledWith('/r/acme/app/analyzing?run=other');
    expect(screen.queryByText(/Analysis complete/)).toBeNull();
  });

  test('progress counters are whole numbers, never abbreviated', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({ progress: { done: 12_345, total: 250_000, label: 'commits' } })}
      />,
    );
    expect(screen.getByText('12,345 / 250,000 commits')).toBeTruthy();
  });

  test('warnings are listed with their user copy', () => {
    render(
      <ProgressView
        owner="acme"
        name="app"
        initial={response({
          warnings: [
            {
              code: 'ownership_sampled',
              message: 'Code ownership is estimated from a sample of files.',
            },
          ],
        })}
      />,
    );
    expect(screen.getByText('1 note about this analysis')).toBeTruthy();
    expect(screen.getByText('Code ownership is estimated from a sample of files.')).toBeTruthy();
  });

  test('keeps the last state through a connection problem and says so', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    render(<ProgressView owner="acme" name="app" initial={response()} />);
    await tick(2100);
    expect(screen.getByText(/Connection problem/)).toBeTruthy();
    expect(screen.getByText('Reading commit history')).toBeTruthy();
  });

  test('an unknown run stops polling with a message', async () => {
    const fetchMock = fetchReturning({ error: { code: 'NOT_FOUND', message: 'x' } }, 404);
    vi.stubGlobal('fetch', fetchMock);
    render(<ProgressView owner="acme" name="app" initial={response()} />);
    await tick(2100);
    expect(screen.getByRole('alert').textContent).toContain('could not be found');
    await tick(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
