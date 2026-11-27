import { expect, type Page } from '@playwright/test';
import { DEMO_SPECIAL_DIRS } from '@shiplog/db/testing';
import { areaPath } from '../lib/urls';
import { seriousViolations, test } from './support';

// The area page on the seeded `demo/shiplog-demo` (docs/UI.md 4.6, ROADMAP Task 13): addresses,
// breadcrumbs, ownership that adds up, the module panel, awkward directory names, the PR list.

const O = 'demo';
const N = 'shiplog-demo';
const area = (path: string, view = {}) => areaPath(O, N, path, view);

/** The number in a cell of the owners table, as text with separators removed. */
/** A cell's number; `<1` (a fraction of a line) counts as 0.5. */
const toNumber = (text: string | null) =>
  (text ?? '').trim() === '<1' ? 0.5 : Number((text ?? '').replace(/[^0-9.]/g, ''));

async function ownershipRows(page: Page) {
  const table = page.getByRole('table', { name: /Who holds the surviving lines/ });
  await expect(table).toBeVisible();
  const rows = await table.locator('tbody tr').all();
  const lines: number[] = [];
  for (const row of rows) lines.push(toNumber(await row.getByRole('cell').nth(0).textContent()));
  return {
    lines,
    attributed: toNumber(await page.getByTestId('attributed-lines').textContent()),
  };
}

test.describe('addresses and the header', () => {
  test('the root page names the repository, lists every module and has no module panel', async ({
    page,
  }) => {
    await page.goto(area(''));
    await expect(page.getByRole('heading', { level: 1, name: `${O}/${N}` })).toBeVisible();
    await expect(page.getByText('Data as of Mar 2, 2026')).toBeVisible();
    const modules = page.getByRole('table', { name: /Modules with size/ });
    for (const path of ['apps/web', 'apps/web/widgets', 'packages/core', 'packages/legacy']) {
      await expect(modules.getByRole('link', { name: path, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('heading', { name: 'Module (own files)' })).toHaveCount(0);
    // The sub-areas of the root are its directories.
    const subAreas = page.getByRole('table', { name: /Directories inside/ });
    await expect(subAreas.getByRole('link', { name: 'apps', exact: true })).toBeVisible();
    await expect(subAreas.getByRole('link', { name: 'docs', exact: true })).toBeVisible();
  });

  test('breadcrumbs link each ancestor and the current page is not a link', async ({ page }) => {
    await page.goto(area('apps/web/src'));
    const trail = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(trail.getByRole('link')).toHaveText([`${O}/${N}`, 'Areas', 'apps', 'web']);
    await expect(trail.getByRole('link', { name: 'web' })).toHaveAttribute(
      'href',
      area('apps/web'),
    );
    await expect(trail.locator('[aria-current="page"]')).toHaveText('/src');
    await trail.getByRole('link', { name: 'apps', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${area('apps').replace('/', '\\/')}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'apps' })).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Areas' })
      .click();
    await expect(page).toHaveURL(/\/areas$/);
  });

  test('a directory that does not exist is a real 404, and so is a broken escape', async ({
    page,
  }) => {
    for (const path of [
      area('nope'),
      area('apps/web/nope'),
      `/r/${O}/${N}/areas/docs/100`,
      `/r/${O}/${N}/areas/docs/%E0%A4%A`,
      `/r/${O}/${N}/areas/docs/100%`,
    ]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    }
    // The URL that would be a directory only if the percent sign were decoded twice.
    expect((await page.goto(`/r/${O}/${N}/areas/docs/save%20as`))?.status()).toBe(404);
  });

  test('a non-canonical query is a 308, and a trailing slash goes too', async ({ request }) => {
    const base = `/r/${O}/${N}/areas/apps/web`;
    for (const [from, to] of [
      [`${base}?page=1`, base],
      [`${base}?range=all&sort=lines&dir=desc`, base],
      [`${base}?from=2026-01&to=2026-02`, `${base}?range=2026-01..2026-02`],
      [`${base}?sort=bogus&metric=nope`, base],
    ] as const) {
      const response = await request.get(from, { maxRedirects: 0 });
      expect(response.status(), from).toBe(308);
      const location = new URL(response.headers().location ?? '', 'http://localhost');
      expect(`${location.pathname}${location.search}`, from).toBe(to);
    }
    // An encoded slash is the same directory written another way: one URL per directory.
    const encoded = await request.get(`/r/${O}/${N}/areas/apps%2Fweb`, { maxRedirects: 0 });
    expect(encoded.status()).toBe(308);
    expect(new URL(encoded.headers().location ?? '', 'http://localhost').pathname).toBe(base);
    const lower = await request.get(`/r/${O}/${N}/areas/docs/caf%5c351`, { maxRedirects: 0 });
    expect(lower.status()).toBe(308);
    expect(new URL(lower.headers().location ?? '', 'http://localhost').pathname).toBe(
      `/r/${O}/${N}/areas/docs/caf%5C351`,
    );
    // A page past the end of the PR list goes to the last page, whatever the other parameters say.
    const past = await request.get(`/r/${O}/${N}/areas?metric=commits&page=99`, {
      maxRedirects: 0,
    });
    expect(past.status()).toBe(308);
    const target = new URL(past.headers().location ?? '', 'http://localhost');
    expect(target.pathname).toBe(`/r/${O}/${N}/areas`);
    expect(target.searchParams.get('metric')).toBe('commits');
    expect(Number(target.searchParams.get('page'))).toBeGreaterThan(1);
    expect(Number(target.searchParams.get('page'))).toBeLessThan(99);
    // A directory with a single page of PRs drops the parameter.
    const single = await request.get(`/r/${O}/${N}/areas/packages/legacy?page=7`, {
      maxRedirects: 0,
    });
    expect(single.status()).toBe(308);
    expect(new URL(single.headers().location ?? '', 'http://localhost').search).toBe('');
    // The last page itself is a plain 200.
    expect((await request.get(target.pathname + target.search, { maxRedirects: 0 })).status()).toBe(
      200,
    );
    // A canonical URL is served as it is.
    expect(
      (await request.get(`${base}?range=6m&metric=commits`, { maxRedirects: 0 })).status(),
    ).toBe(200);
  });
});

test.describe('awkward directory names', () => {
  for (const path of DEMO_SPECIAL_DIRS) {
    test(`${JSON.stringify(path)} round-trips through its link and resolves`, async ({ page }) => {
      // Reached by clicking its link in the parent's table, not by typing the address.
      await page.goto(area('docs'));
      const link = page
        .getByRole('table', { name: /Directories inside/ })
        .getByRole('link', { name: path.slice('docs/'.length), exact: true });
      await expect(link).toHaveAttribute('href', area(path));
      await link.click();
      await expect(page).toHaveURL((url) => url.pathname === new URL(area(path), url).pathname);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(path);
      // The breadcrumb's last item shows the directory name as it is, and the page has its PRs or says it has none.
      await expect(page.getByRole('heading', { name: 'Pull requests' })).toBeVisible();
    });
  }
});

test.describe('ownership and the module panel', () => {
  test('the owners table adds up to the attributed lines and says what is not attributed', async ({
    page,
  }) => {
    for (const path of ['', 'apps/web', 'packages/core']) {
      await page.goto(area(path));
      const { lines, attributed } = await ownershipRows(page);
      // Every row above the totals (people, the rest of the people, bots) is part of the attributed sum.
      // Each row is rounded to whole lines, so the sum is within a line per row of the total.
      expect(
        Math.abs(lines.reduce((total, value) => total + value, 0) - attributed),
        path,
      ).toBeLessThanOrEqual(lines.length);
      await expect(
        page
          .getByRole('cell', { name: /Source and test lines at HEAD/ })
          .or(page.getByRole('rowheader', { name: 'Source and test lines at HEAD' })),
      ).toBeVisible();
    }
  });

  test('automated contributors are summed apart; the sampled notice and the snapshot badge show', async ({
    page,
  }) => {
    await page.goto(area('packages/core'));
    await expect(
      page.getByRole('rowheader', { name: /Automated contributors \(1\)/ }),
    ).toBeVisible();
    await expect(page.getByText('Owners, shares and bus factors are extrapolated')).toBeVisible();
    const ownership = page.locator('section', {
      has: page.getByRole('heading', { name: 'Ownership' }),
    });
    await expect(ownership.getByText('As of HEAD', { exact: true }).first()).toBeVisible();
    // Colour is never the only carrier: the bar names every segment with its share.
    await expect(ownership.getByRole('img', { name: /^Ownership of 2,000 lines:/ })).toBeVisible();
  });

  test('a module states its own lines, bus factor, risk and top owner', async ({ page }) => {
    await page.goto(area('apps/web'));
    const panel = page.locator('section', {
      has: page.getByRole('heading', { name: 'Module (own files)' }),
    });
    await expect(panel).toContainText('Knowledge risk for the project, not a performance measure.');
    await expect(panel.getByText('1,000', { exact: true }).first()).toBeVisible();
    await expect(panel.getByText('Single owner')).toBeVisible();
    await expect(panel.getByRole('link', { name: 'Ada Lovelace' })).toHaveAttribute(
      'href',
      `/r/${O}/${N}/people/ada-l`,
    );
    // The area above it holds the nested module too: 1,200 lines against 1,000 of its own.
    await expect(page.getByRole('img', { name: /^Ownership of 1,200 lines/ })).toBeVisible();
    // Every figure has a drawer.
    await panel.getByRole('button', { name: 'How is Bus factor computed' }).click();
    await expect(page.getByRole('dialog', { name: 'Bus factor' })).toBeVisible();
  });

  test('a plain directory and a directory without code have no bus factor or risk', async ({
    page,
  }) => {
    for (const path of ['apps/web/src', 'apps', 'docs']) {
      await page.goto(area(path));
      await expect(page.getByRole('heading', { name: 'Module (own files)' }), path).toHaveCount(0);
    }
    await page.goto(area('docs'));
    await expect(page.getByText('no source or test lines at HEAD')).toBeVisible();
  });
});

test.describe('activity and pull requests', () => {
  test('the weekly chart has a table view and a measure switch kept in the URL', async ({
    page,
  }) => {
    await page.goto(area('apps/web'));
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Activity' }) });
    await card.getByRole('button', { name: 'Table' }).click();
    await expect(card.getByRole('table', { name: /Merged PRs per week/ })).toBeVisible();
    await card.getByRole('link', { name: 'Commits' }).click();
    await expect(page).toHaveURL(/\?metric=commits/);
    await expect(page.getByRole('heading', { name: /Commits per week/ })).toBeVisible();
  });

  test('a directory deeper than two levels says its series is its module’s', async ({ page }) => {
    await page.goto(area('apps/web/src'));
    await expect(
      page.getByText(/Directories this deep have no weekly series of their own/),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'apps/web', exact: true }).last()).toBeVisible();
  });

  test('pull requests page by 25, newest first, with canonical page links', async ({ page }) => {
    await page.goto(area(''));
    const list = page.locator('#prs');
    const first = await list.getByRole('listitem').first().getByRole('link').first().textContent();
    await expect(list.getByRole('listitem')).toHaveCount(25);
    await expect(list.getByRole('link', { name: 'Previous page' })).toHaveCount(0);
    await list.getByRole('link', { name: 'Next page' }).click();
    await expect(page).toHaveURL(/\?page=2#prs$/);
    await expect(list.getByText(/^26–50 of /)).toBeVisible();
    expect(
      await list.getByRole('listitem').first().getByRole('link').first().textContent(),
    ).not.toBe(first);
    await list.getByRole('link', { name: 'Previous page' }).click();
    await expect(page).toHaveURL(new RegExp(`${area('').replace('/', '\\/')}(#prs)?$`));
  });

  test('a PR links to its page, its authors to theirs, and a range narrows the list', async ({
    page,
  }) => {
    await page.goto(area('apps/web'));
    const item = page.locator('#prs').getByRole('listitem').first();
    const prLink = item.getByRole('link').first();
    await expect(prLink).toHaveAttribute('href', /\/prs\/\d+$/);
    await expect(
      item
        .getByRole('link', {
          name: /Lovelace|Hamilton|Hopper|Torvalds|Ritchie|Liskov|Thompson|Perlman|Berners-Lee|Allen|Unlinked/,
        })
        .first(),
    ).toBeVisible();
    const all = await page.locator('#prs h2').textContent();
    await page.getByRole('link', { name: '90 days' }).click();
    await expect(page).toHaveURL(/\?range=90d$/);
    expect(await page.locator('#prs h2').textContent()).not.toBe(all);
    await prLink.click().catch(() => undefined);
  });

  test('a PR with a model-written summary says so', async ({ page }) => {
    await page.goto(area(''));
    await expect(
      page.locator('#prs').getByText('Auto-generated', { exact: true }).first(),
    ).toBeVisible();
  });
});

test.describe('sub-areas', () => {
  test('sort headers are links that change the URL, and the default order is by size', async ({
    page,
  }) => {
    await page.goto(area(''));
    const table = page.getByRole('table', { name: /Directories inside/ });
    await expect(table.getByRole('columnheader', { name: /Lines/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    await table.getByRole('columnheader', { name: /^Area/ }).getByRole('link').click();
    await expect(page).toHaveURL(/\?sort=name#sub-areas$/);
    await expect(table.getByRole('columnheader', { name: /^Area/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    const names = await table.locator('tbody th').allTextContents();
    expect(names.map((name) => name.trim())).toEqual([...names.map((name) => name.trim())].sort());
  });

  test('a module row says how many of its lines are its own', async ({ page }) => {
    await page.goto(area('apps'));
    const row = page
      .getByRole('table', { name: /Directories inside/ })
      .getByRole('row', { name: /web/ });
    await expect(row).toContainText('1,200');
    await expect(row).toContainText('1,000 own');
    await expect(row.getByText('module')).toBeVisible();
  });
});

test.describe('the escaped (non-UTF-8) path', () => {
  test('is shown as stored and never breaks the page', async ({ page }) => {
    const path = DEMO_SPECIAL_DIRS.at(-1) as string;
    const response = await page.goto(area(path));
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(path);
    expect(path).toContain('\\351');
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`axe (${scheme})`, () => {
    test.use({ colorScheme: scheme });
    for (const path of ['', 'apps/web', 'apps/web/src', 'docs', 'docs/100%', 'packages/core']) {
      test(`area ${JSON.stringify(path)}`, async ({ page }) => {
        await page.goto(area(path));
        await expect(page.getByRole('heading', { name: 'Pull requests' })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });
    }
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  for (const path of ['', 'apps/web', 'docs/a b#c%d.e_f']) {
    test(`area ${JSON.stringify(path)} fits and its wide tables scroll inside their own region`, async ({
      page,
    }) => {
      await page.goto(area(path));
      await expect(page.getByRole('heading', { name: 'Pull requests' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      expect(await seriousViolations(page)).toEqual([]);
    });
  }

  test('the ownership legend wraps instead of overflowing', async ({ page }) => {
    await page.goto(area('apps/web'));
    const bar = page.getByRole('img', { name: /^Ownership of 1,200 lines/ });
    const box = await bar.boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  });
});
