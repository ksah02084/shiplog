import { expect } from '@playwright/test';
import { prPath } from '../lib/urls';
import { closeDb, openDb, seriousViolations, test } from './support';

// The pull request page on the seeded `demo/shiplog-demo` (docs/UI.md 4.7, ROADMAP Task 13).

const O = 'demo';
const N = 'shiplog-demo';
const db = openDb();
test.afterAll(async () => {
  await closeDb(db);
});

/** The first PR number matching a condition of the seed, by SQL. */
async function pr(where: string): Promise<number> {
  const rows = await db.$client.unsafe<{ n: number }[]>(`
    SELECT pr.number::int AS n FROM pull_requests pr
    JOIN repos r ON r.id = pr.repo_id AND r.owner = '${O}' AND r.name = '${N}'
    WHERE pr.state = 'merged' AND ${where} ORDER BY pr.number LIMIT 1`);
  const row = rows[0];
  if (!row) throw new Error(`no PR for ${where}`);
  return row.n;
}

const coauthored = () =>
  pr(`EXISTS (SELECT 1 FROM run_pr_credits c WHERE c.pr_number = pr.number AND c.role = 'coauthor'
        AND c.run_id = r.current_run_id)`);
const withLockfile = () =>
  pr(
    `EXISTS (SELECT 1 FROM pr_files f WHERE f.repo_id = pr.repo_id AND f.pr_number = pr.number AND f.path = 'pnpm-lock.yaml')`,
  );
const withIssue = () =>
  pr(`EXISTS (SELECT 1 FROM pr_issue_links l JOIN issues i ON i.repo_id = l.repo_id AND i.number = l.issue_number
        WHERE l.repo_id = pr.repo_id AND l.pr_number = pr.number AND i.state = 'closed')`);
const withOpenIssue = () =>
  pr(`EXISTS (SELECT 1 FROM pr_issue_links l JOIN issues i ON i.repo_id = l.repo_id AND i.number = l.issue_number
        WHERE l.repo_id = pr.repo_id AND l.pr_number = pr.number AND i.state = 'open')`);
const withReviews = () =>
  pr(`EXISTS (SELECT 1 FROM pr_reviews v WHERE v.repo_id = pr.repo_id AND v.pr_number = pr.number AND v.is_substantive)
      AND EXISTS (SELECT 1 FROM pr_reviews v WHERE v.repo_id = pr.repo_id AND v.pr_number = pr.number AND v.state = 'approved')`);
const withSummary = () =>
  pr(
    `EXISTS (SELECT 1 FROM pr_summaries s WHERE s.repo_id = pr.repo_id AND s.pr_number = pr.number)`,
  );

test.describe('the page of a merged PR', () => {
  test('lists credited authors with roles and labels the merger as not credited', async ({
    page,
  }) => {
    const number = await coauthored();
    await page.goto(prPath(O, N, number));
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`#${number}`);
    const credited = page.locator('dl');
    await expect(credited.getByText('Author', { exact: true })).toBeVisible();
    await expect(credited.getByText('Co-author', { exact: true })).toBeVisible();
    // Credited people link to their pages.
    await expect(credited.getByRole('link').first()).toHaveAttribute('href', /\/people\/[^/]+$/);
    const merger = page
      .locator('div', { has: page.getByText('Merged by', { exact: true }) })
      .last();
    await expect(merger.getByText('Not credited', { exact: true })).toBeVisible();
    await expect(
      page.getByText('The merger is shown for context; credit goes to the authors only.'),
    ).toBeVisible();
    // The title is a link to GitHub; the data-as-of line opens the run details.
    await expect(page.getByRole('link', { name: `#${number} on GitHub` })).toHaveAttribute(
      'href',
      `https://github.com/${O}/${N}/pull/${number}`,
    );
    await expect(page.getByText('Data as of Mar 2, 2026')).toBeVisible();
  });

  test('a PR merged by its own author says the merger is also credited, not that they are not', async ({
    page,
  }) => {
    const number = await pr(`pr.merged_by_person_id = pr.author_person_id`);
    await page.goto(prPath(O, N, number));
    await expect(page.getByText('Merged by', { exact: true })).toBeVisible();
    await expect(page.getByText('Also credited as author', { exact: true })).toBeVisible();
    await expect(page.getByText('Not credited', { exact: true })).toHaveCount(0);
  });

  test('shows the files with their class and why a file is excluded', async ({ page }) => {
    await page.goto(prPath(O, N, await withLockfile()));
    const files = page.getByRole('table', { name: 'Files changed by this pull request' });
    const lock = files.getByRole('row', { name: /pnpm-lock\.yaml/ });
    await expect(lock).toContainText('lockfile');
    await expect(lock).toContainText('Excluded: lockfile');
    await expect(files.getByText('Counted').first()).toBeVisible();
    // A file's area is a link that resolves.
    await expect(files.getByRole('link').first()).toHaveAttribute('href', /\/areas/);
    await expect(page.getByText(/\d+ counted, \d+ excluded \(/)).toBeVisible();
    await page.getByRole('button', { name: 'How is Changed lines (effective) computed' }).click();
    await expect(page.getByRole('dialog', { name: 'Changed lines (effective)' })).toBeVisible();
  });

  test('lists reviews with substantive markers and the first response', async ({ page }) => {
    await page.goto(prPath(O, N, await withReviews()));
    const reviews = page.getByRole('table', { name: 'Reviews submitted on this pull request' });
    await expect(reviews.getByText('Substantive', { exact: true }).first()).toBeVisible();
    await expect(reviews.getByText('Approval only', { exact: true }).first()).toBeVisible();
    await expect(reviews.getByText('First response', { exact: true })).toHaveCount(1);
    await expect(reviews.getByRole('link').first()).toHaveAttribute('href', /\/people\/[^/]+$/);
  });

  test('lists linked issues with their weights and whether they count', async ({ page }) => {
    await page.goto(prPath(O, N, await withIssue()));
    const issues = page.getByRole('table', { name: 'Issues linked from this pull request' });
    await expect(issues.getByText('Closed by this PR')).toBeVisible();
    await expect(issues.getByRole('cell', { name: /^[1-5]\.\d$/ })).toBeVisible();
    await expect(issues.getByRole('link', { name: /#\d+ on GitHub/ })).toHaveAttribute(
      'href',
      new RegExp(`github\\.com/${O}/${N}/issues/\\d+$`),
    );

    await page.goto(prPath(O, N, await withOpenIssue()));
    await expect(
      page
        .getByRole('table', { name: 'Issues linked from this pull request' })
        .getByText('Open, not counted'),
    ).toBeVisible();
  });

  test('labels a written summary and never renders the PR body', async ({ page }) => {
    await page.goto(prPath(O, N, await withSummary()));
    await expect(page.getByText('Auto-generated from PR history')).toBeVisible();
    for (const number of [await withSummary(), await coauthored(), await withLockfile()]) {
      const response = await page.goto(prPath(O, N, number));
      const html = (await response?.text()) ?? '';
      expect(html).not.toContain('BODY_SENTINEL');
    }
  });

  test('lists the landing commits with their short SHA linked to GitHub', async ({ page }) => {
    await page.goto(prPath(O, N, await coauthored()));
    const commits = page.locator('section', {
      has: page.getByRole('heading', { name: /Landing commits/ }),
    });
    await expect(
      commits.getByRole('link', { name: /^[0-9a-f]{7} on GitHub$/ }).first(),
    ).toHaveAttribute('href', /github\.com\/demo\/shiplog-demo\/commit\/[0-9a-f]{40}$/);
  });

  test('the modules it touched link to their area pages', async ({ page }) => {
    await page.goto(
      prPath(
        O,
        N,
        await pr(
          `EXISTS (SELECT 1 FROM pr_files f WHERE f.repo_id = pr.repo_id AND f.pr_number = pr.number AND f.path LIKE 'apps/web/widgets/%')`,
        ),
      ),
    );
    const modules = page
      .locator('div', { has: page.getByText('Modules touched', { exact: true }) })
      .last();
    await expect(
      modules.getByRole('link', { name: 'apps/web/widgets', exact: true }),
    ).toHaveAttribute('href', `/r/${O}/${N}/areas/apps/web/widgets`);
    await expect(modules.getByText('primary')).toBeVisible();
  });
});

test.describe('other states and addresses', () => {
  test('an open draft PR shows its author and says credit comes at merge', async ({ page }) => {
    await page.goto(prPath(O, N, 901));
    await expect(page.getByText('Open', { exact: true })).toBeVisible();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
    await expect(page.getByText('Credit is given when a PR is merged.')).toBeVisible();
    await expect(page.getByText('Merged by')).toHaveCount(0);
    await page.goto(prPath(O, N, 902));
    await expect(page.getByText('Closed, not merged')).toBeVisible();
  });

  test('an unknown number is a 404 and a padded number is a 308', async ({ page, request }) => {
    for (const path of [
      `/r/${O}/${N}/prs/99999`,
      `/r/${O}/${N}/prs/abc`,
      `/r/${O}/${N}/prs/0`,
      `/r/${O}/${N}/prs/-3`,
    ]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
    }
    const padded = await request.get(`/r/${O}/${N}/prs/0012`, { maxRedirects: 0 });
    expect(padded.status()).toBe(308);
    expect(new URL(padded.headers().location ?? '', 'http://localhost').pathname).toBe(
      `/r/${O}/${N}/prs/12`,
    );
  });

  test('the renamed repository address redirects to the canonical one', async ({ request }) => {
    const response = await request.get(`/r/${O}/shiplog-demo-legacy/prs/12`, { maxRedirects: 0 });
    expect(response.status()).toBe(308);
    expect(new URL(response.headers().location ?? '', 'http://localhost').pathname).toBe(
      `/r/${O}/${N}/prs/12`,
    );
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`axe (${scheme})`, () => {
    test.use({ colorScheme: scheme });
    test('a merged PR with files, reviews, issues and commits', async ({ page }) => {
      await page.goto(prPath(O, N, await withLockfile()));
      await expect(page.getByRole('heading', { name: 'Files' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.goto(prPath(O, N, await withReviews()));
      await expect(page.getByRole('heading', { name: /Reviews/ })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.goto(prPath(O, N, await withIssue()));
      expect(await seriousViolations(page)).toEqual([]);
      await page.goto(prPath(O, N, 901));
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 } });
  test('the page fits and tables scroll inside their own region', async ({ page }) => {
    await page.goto(prPath(O, N, await withLockfile()));
    await expect(page.getByRole('heading', { name: 'Files' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    expect(await seriousViolations(page)).toEqual([]);
  });
});
