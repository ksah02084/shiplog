import { AppError } from '@shiplog/core';
import { describe, expect, test, vi } from 'vitest';
import { type AnalyzeDeps, analyzeRepoInput } from './analyze';

const RUN = '01900000-0000-7000-8000-000000000001';

function deps(request: AnalyzeDeps['request']) {
  const logError = vi.fn();
  return { deps: { request, logError } satisfies AnalyzeDeps, logError };
}

describe('analyzeRepoInput', () => {
  test('rejects input that is not a repository without calling the database', async () => {
    const request = vi.fn();
    const { deps: d } = deps(request);
    for (const input of [
      { repo: 'not a repo' },
      { repo: 'https://gitlab.com/a/b' },
      { repo: '' },
      { repo: 42 },
      { nothing: true },
      null,
    ]) {
      const outcome = await analyzeRepoInput(d, input);
      expect(outcome).toEqual({
        ok: false,
        code: 'INVALID_REPO_URL',
        message: 'That does not look like a GitHub repository. Use owner/repo or a github.com URL.',
      });
    }
    expect(request).not.toHaveBeenCalled();
  });

  test('never echoes the submitted text', async () => {
    const { deps: d } = deps(vi.fn());
    const outcome = await analyzeRepoInput(d, { repo: '<script>alert(1)</script>' });
    expect(JSON.stringify(outcome)).not.toContain('script');
  });

  test('created and existing runs go to the progress page', async () => {
    for (const kind of ['created', 'existing_active'] as const) {
      const request = vi.fn().mockResolvedValue({ kind, runId: RUN });
      const outcome = await analyzeRepoInput(deps(request).deps, {
        repo: 'https://github.com/Acme/App/tree/main',
      });
      expect(request).toHaveBeenCalledWith('Acme', 'App');
      expect(outcome).toEqual({ ok: true, redirectTo: `/r/Acme/App/analyzing?run=${RUN}` });
    }
  });

  test('a recently analyzed repository goes straight to its dashboard', async () => {
    const request = vi.fn().mockResolvedValue({ kind: 'cooldown', runId: RUN });
    const outcome = await analyzeRepoInput(deps(request).deps, { repo: 'acme/app' });
    expect(outcome).toEqual({ ok: true, redirectTo: '/r/acme/app' });
  });

  test('capacity is reported with friendly copy', async () => {
    const request = vi.fn().mockRejectedValue(new AppError('CAPACITY_EXCEEDED', 'full'));
    const { deps: d, logError } = deps(request);
    const outcome = await analyzeRepoInput(d, { repo: 'acme/app' });
    expect(outcome).toEqual({
      ok: false,
      code: 'CAPACITY_EXCEEDED',
      message: 'Too many analyses are running right now. Please try again later.',
    });
    expect(logError).not.toHaveBeenCalled();
  });

  test('unexpected failures are logged and reported generically', async () => {
    const request = vi.fn().mockRejectedValue(new Error('connection refused to db.internal'));
    const { deps: d, logError } = deps(request);
    const outcome = await analyzeRepoInput(d, { repo: 'acme/app' });
    expect(outcome).toMatchObject({ ok: false, code: 'INTERNAL' });
    expect(JSON.stringify(outcome)).not.toContain('db.internal');
    expect(logError).toHaveBeenCalledOnce();
  });
});
