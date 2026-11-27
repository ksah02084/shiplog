import { expect } from '@playwright/test';
import { updateRun } from '@shiplog/db/testing';
import { closeDb, openDb, requestRun, runIdFrom, test, uniqueRepo } from './support';

const db = openDb();
test.afterAll(async () => {
  await closeDb(db);
});

const CLONED = { startedAt: '2026-03-02T10:00:00.000Z', finishedAt: '2026-03-02T10:00:42.000Z' };

test.describe('progress page', () => {
  test('reflects a stage change written to the database within 5 seconds', async ({ page }) => {
    const { owner, name } = uniqueRepo('stages');
    const runId = await requestRun(page, owner, name);
    await expect(page.getByText('Waiting to start').first()).toBeVisible();
    await expect(page.getByRole('listitem')).toHaveCount(7);

    await updateRun(db, runId, {
      status: 'running',
      stage: 'scanning_history',
      stages: {
        cloning: { status: 'done', ...CLONED, attempts: 1 },
        scanning_history: {
          status: 'running',
          startedAt: CLONED.finishedAt,
          finishedAt: null,
          attempts: 1,
        },
      },
      progress: { done: 1200, total: 5000, label: 'commits' },
    });
    await expect(page.getByText('Analysis in progress')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('1,200 / 5,000 commits')).toBeVisible();
    await expect(page.getByText('Done · 42s')).toBeVisible();
    await expect(page.locator('[aria-live="polite"]')).toHaveText('Now: Reading commit history.');
    await expect(page.locator('li[aria-current="step"]')).toContainText('Reading commit history');
  });

  test.describe('paused on a rate limit', () => {
    // A zone far from UTC, so "local time first, UTC alongside" is visible in the text.
    test.use({ timezoneId: 'Asia/Tokyo', locale: 'en-US' });

    test('shows a paused state with the resume time in local time and UTC', async ({ page }) => {
      const { owner, name } = uniqueRepo('paused');
      const runId = await requestRun(page, owner, name);
      await updateRun(db, runId, {
        status: 'running',
        stage: 'fetching_github',
        stages: {
          fetching_github: {
            status: 'running',
            startedAt: CLONED.startedAt,
            finishedAt: null,
            attempts: 1,
          },
        },
        waitingUntil: new Date('2099-01-01T14:05:00Z'),
      });
      await expect(page.getByText('Paused', { exact: true }).first()).toBeVisible({
        timeout: 5000,
      });
      await expect(
        page.getByText(/Paused until 11:05 PM \(14:05 UTC\) because of the GitHub rate limit/),
      ).toBeVisible();
      await expect(page.locator('li[aria-current="step"]')).toContainText('Paused');
    });
  });

  test.describe('paused on the summary provider', () => {
    test('says the summary provider is rate limited, not GitHub', async ({ page }) => {
      const { owner, name } = uniqueRepo('paused-llm');
      const runId = await requestRun(page, owner, name);
      await updateRun(db, runId, {
        status: 'running',
        stage: 'summarizing',
        stages: {
          summarizing: {
            status: 'running',
            startedAt: CLONED.startedAt,
            finishedAt: null,
            attempts: 1,
          },
        },
        waitingUntil: new Date('2099-01-01T14:05:00Z'),
      });
      await expect(page.getByText(/because the summary provider is rate limiting us/)).toBeVisible({
        timeout: 5000,
      });
      await expect(page.getByText(/GitHub rate limit/)).toHaveCount(0);
      await expect(page.locator('[aria-live="polite"]')).toHaveText(
        'Paused because the summary provider is rate limited.',
      );
    });
  });

  test('a failed run shows safe copy and a retry that starts a new run', async ({ page }) => {
    const { owner, name } = uniqueRepo('failed');
    const runId = await requestRun(page, owner, name);
    await updateRun(db, runId, {
      status: 'failed',
      stage: 'cloning',
      errorCode: 'REPO_NOT_FOUND',
      errorMessage: 'GET /repos 404 at internal/path/secret.ts',
      finishedAt: new Date(),
    });
    await expect(
      page.getByRole('alert').filter({ hasText: 'We could not find that repository on GitHub.' }),
    ).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('secret.ts')).toHaveCount(0);
    // Stages that never started are marked as such, not as waiting.
    await expect(page.getByText('Not run').first()).toBeVisible();
    await expect(page.getByText('Waiting', { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForURL(
      (url) => url.searchParams.get('run') !== null && url.searchParams.get('run') !== runId,
    );
    expect(runIdFrom(page.url())).not.toBe(runId);
    await expect(page.getByText('Waiting to start').first()).toBeVisible();
  });

  test('a ready run redirects to the repository page', async ({ page }) => {
    const { owner, name } = uniqueRepo('ready');
    const runId = await requestRun(page, owner, name);
    await updateRun(db, runId, { status: 'ready', stage: 'summarizing', finishedAt: new Date() });
    await page.waitForURL(`/r/${owner}/${name}`, { timeout: 5000 });
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`${owner}/${name}`);
  });

  test('a replaced run says so and links to the repository, never "complete"', async ({ page }) => {
    const { owner, name } = uniqueRepo('replaced');
    const runId = await requestRun(page, owner, name);
    await updateRun(db, runId, { status: 'superseded', finishedAt: new Date() });
    await expect(page.getByText('This analysis was replaced.')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Analysis complete')).toHaveCount(0);
    await page.getByRole('link', { name: `Go to ${owner}/${name}` }).click();
    await expect(page).toHaveURL(`/r/${owner}/${name}`);
    await expect(page.getByText('This analysis was replaced.')).toBeVisible();
  });

  test('a replaced run with a known successor follows it', async ({ page }) => {
    const first = uniqueRepo('old');
    const second = uniqueRepo('new');
    const oldRun = await requestRun(page, first.owner, first.name);
    const newRun = await requestRun(page, second.owner, second.name);
    await updateRun(db, oldRun, { status: 'superseded', duplicateOfRunId: newRun });
    await page.goto(`/r/${first.owner}/${first.name}/analyzing?run=${oldRun}`);
    await page.waitForURL(
      new RegExp(`/r/${second.owner}/${second.name}/analyzing\\?run=${newRun}`),
    );
  });

  test('a repository that was renamed answers to its old name too', async ({ page }) => {
    await page.goto('/r/demo/shiplog-demo-legacy');
    await expect(page).toHaveURL('/r/demo/shiplog-demo');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('demo/shiplog-demo');
  });

  test('the progress address of a finished repository goes straight to it', async ({ page }) => {
    await page.goto('/r/demo/shiplog-demo/analyzing');
    await expect(page).toHaveURL('/r/demo/shiplog-demo');
  });

  test('an unknown repository offers to analyze it without calling GitHub', async ({ page }) => {
    await page.goto('/r/nobody/never-analyzed');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      'has not been analyzed yet',
    );
    await expect(page.getByRole('button', { name: 'Analyze' })).toBeVisible();
  });
});
