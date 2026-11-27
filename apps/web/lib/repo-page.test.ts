import type { RepoRef, RunStatus } from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import { decideRepoPage } from './repo-page';

const LIVE = '01900000-0000-7000-8000-000000000001';
const NEWER = '01900000-0000-7000-8000-000000000002';

const repo = (over: Partial<RepoRef> = {}): RepoRef => ({
  id: 1,
  owner: 'Acme',
  name: 'Widgets',
  description: null,
  primaryLanguage: null,
  isPrivate: false,
  isArchived: false,
  isFork: false,
  liveRunId: LIVE,
  ...over,
});

const run = (over: Partial<RunStatus> = {}): RunStatus => ({
  id: NEWER,
  status: 'ready',
  stage: null,
  stages: {},
  progress: null,
  warnings: [],
  errorCode: null,
  errorMessage: null,
  duplicateOfRunId: null,
  waitingUntil: null,
  requestedOwner: 'Acme',
  requestedName: 'Widgets',
  repo: { owner: 'Acme', name: 'Widgets' },
  createdAt: new Date('2026-03-02T09:00:00Z'),
  startedAt: null,
  finishedAt: null,
  ...over,
});

const target = { owner: 'acme', name: 'widgets' };

describe('decideRepoPage', () => {
  test('an unknown repository is not analyzed yet', () => {
    expect(decideRepoPage({ target, repo: null, latest: null })).toEqual({ kind: 'not_analyzed' });
  });

  test('a renamed repository redirects to its canonical name; a case difference does not', () => {
    expect(
      decideRepoPage({ target: { owner: 'acme', name: 'old-name' }, repo: repo(), latest: null }),
    ).toEqual({ kind: 'redirect', to: '/r/Acme/Widgets' });
    expect(decideRepoPage({ target, repo: repo(), latest: null }).kind).toBe('live');
  });

  test('an active run without live data goes to the progress page', () => {
    for (const status of ['queued', 'running'] as const) {
      expect(
        decideRepoPage({
          target,
          repo: repo({ liveRunId: null }),
          latest: run({ status }),
        }),
      ).toEqual({ kind: 'redirect', to: `/r/Acme/Widgets/analyzing?run=${NEWER}` });
    }
    // A run that has not resolved its repository yet is found through its requested name.
    expect(
      decideRepoPage({ target, repo: null, latest: run({ status: 'queued', repo: null }) }),
    ).toEqual({ kind: 'redirect', to: `/r/acme/widgets/analyzing?run=${NEWER}` });
  });

  test('a failed run without live data shows its error', () => {
    const decision = decideRepoPage({
      target,
      repo: repo({ liveRunId: null }),
      latest: run({ status: 'failed', errorCode: 'REPO_NOT_FOUND' }),
    });
    expect(decision).toMatchObject({ kind: 'failed', owner: 'Acme', name: 'Widgets' });
    expect(decision.kind === 'failed' ? decision.message : '').toBe(
      'We could not find that repository on GitHub.',
    );
  });

  test('a superseded run follows its replacement, or says it was replaced', () => {
    const replaced = run({ status: 'superseded', duplicateOfRunId: LIVE });
    expect(decideRepoPage({ target, repo: repo({ liveRunId: null }), latest: replaced })).toEqual({
      kind: 'redirect',
      to: `/r/Acme/Widgets/analyzing?run=${LIVE}`,
    });
    expect(
      decideRepoPage({
        target,
        repo: repo({ liveRunId: null }),
        latest: run({ status: 'superseded' }),
      }),
    ).toEqual({ kind: 'replaced', owner: 'Acme', name: 'Widgets' });
  });

  test('live data is shown with a notice when the latest run failed', () => {
    const decision = decideRepoPage({
      target,
      repo: repo(),
      latest: run({ status: 'failed', errorCode: 'GITHUB_RATE_LIMITED' }),
    });
    expect(decision).toMatchObject({ kind: 'live', runId: LIVE });
    expect(decision.kind === 'live' ? decision.notice?.kind : null).toBe('failed');
  });

  test('live data is shown with a progress link while a refresh runs', () => {
    expect(
      decideRepoPage({ target, repo: repo(), latest: run({ status: 'running' }) }),
    ).toMatchObject({
      kind: 'live',
      notice: { kind: 'active', progressHref: `/r/Acme/Widgets/analyzing?run=${NEWER}` },
    });
  });

  test('a healthy repository has no notice, including when the latest run is the live one', () => {
    expect(decideRepoPage({ target, repo: repo(), latest: run({ id: LIVE }) })).toMatchObject({
      kind: 'live',
      notice: null,
    });
  });
});
