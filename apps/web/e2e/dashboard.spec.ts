import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { deleteRun, updateRun } from '@shiplog/db/testing';
import { closeDb, openDb, test } from './support';

// The repo dashboard on the seeded `demo/shiplog-demo` (docs/UI.md 4.3, ROADMAP Task 11). The seed
// is deterministic: current run finished 2026-03-02, ten humans, a bot and an unlinked person.

const DASHBOARD = '/r/demo/shiplog-demo';
const db = openDb();
test.afterAll(async () => {
  await closeDb(db);
});

async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target),
    }));
}

/** The value of a fact tile by its label. */
function tile(page: Page, label: string) {
  return page.locator('li', { has: page.getByRole('heading', { level: 3, name: label }) });
}

async function tileValue(page: Page, label: string): Promise<number> {
  const text = await tile(page, label).locator('p').first().textContent();
  return Number((text ?? '').replaceAll(',', ''));
}

const peopleRows = (page: Page) => page.locator('#people tbody tr');

test.describe('dashboard content', () => {
  test('header, facts, people, areas, clusters and recent PRs render from the seed', async ({
    page,
  }) => {
    await page.goto(DASHBOARD);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('demo/shiplog-demo');
    await expect(page.getByText('Data as of Mar 2, 2026')).toBeVisible();
    for (const label of [
      'Contributors',
      'PRs merged',
      'Commits',
      'Lines added (effective)',
      'Modules at risk',
    ]) {
      await expect(page.getByRole('heading', { level: 3, name: label })).toBeVisible();
    }
    // Eleven non-bot people (the bot is listed apart); the unlinked one is included.
    expect(await tileValue(page, 'Contributors')).toBe(11);
    await expect(peopleRows(page)).toHaveCount(11);
    await expect(page.getByText('Unlinked', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Knowledge risk' })).toBeVisible();
    await expect(page.getByText('Orphaned').first()).toBeVisible();
    await expect(page.getByText('Single owner').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Feature clusters' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent merged PRs' })).toBeVisible();
    // Bots are collapsed and not in the people table.
    await expect(page.getByText('Automated contributors (1)')).toBeVisible();
    await expect(page.getByRole('link', { name: 'dependabot[bot]' })).toBeHidden();
  });

  test('shows the sampled-ownership notice and the run warnings', async ({ page }) => {
    await page.goto(DASHBOARD);
    await expect(page.getByText('Estimated from 64% of lines').first()).toBeVisible();
    await page.getByText('2 notes about this analysis').click();
    await expect(
      page.getByText('Code ownership is estimated from a sample of files.').first(),
    ).toBeVisible();
  });

  test('the run details drawer opens from the as-of line', async ({ page }) => {
    await page.goto(DASHBOARD);
    await page.getByRole('button', { name: /Data as of/ }).click();
    const drawer = page.getByRole('dialog', { name: 'Run details' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText('Estimated from a sample (64% of lines)')).toBeVisible();
    await expect(drawer.getByText('seed · seed-fast · seed-smart')).toBeVisible();
    await expect(drawer.getByText('Analyzing ownership')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  });

  test('every person, area and PR name is a link', async ({ page }) => {
    await page.goto(DASHBOARD);
    // One link per person row, and every row names its person with a link.
    for (const row of await peopleRows(page).all()) {
      await expect(row.getByRole('link').first()).toHaveAttribute('href', /\/people\/[^/]+/);
    }
    const hrefs = await page
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
    expect(
      hrefs.filter((href) => /\/r\/demo\/shiplog-demo\/areas\/apps\/web/.test(href)).length,
    ).toBeGreaterThan(0);
    const prLinks = page.locator('a[href^="/r/demo/shiplog-demo/prs/"]');
    expect(await prLinks.count()).toBe(10);
    await expect(prLinks.first()).toHaveText(/^#\d+$/);
  });

  test('contributor, owner and author names are links in clusters, modules and recent PRs', async ({
    page,
  }) => {
    await page.goto(DASHBOARD);
    const peopleLinks = (section: ReturnType<Page['locator']>) =>
      section.locator('a[href*="/people/"]');
    const clusters = page.getByRole('region', { name: 'Feature clusters' });
    await expect(clusters).toBeVisible();
    expect(await peopleLinks(clusters).count()).toBeGreaterThan(0);
    await expect(clusters.locator('a[href*="/areas/"]').first()).toBeVisible();
    // Top owners in the knowledge-risk table.
    const risk = page.locator('#knowledge-risk');
    expect(await peopleLinks(risk).count()).toBeGreaterThan(0);
    // Credited authors of every recent PR.
    const prs = page.getByRole('region', { name: 'Recent merged PRs' });
    await expect(prs).toBeVisible();
    for (const item of await prs.locator('li').all()) {
      expect(await peopleLinks(item).count()).toBeGreaterThan(0);
    }
  });

  test('every explained figure has a how-is-this-computed drawer', async ({ page }) => {
    await page.goto(DASHBOARD);
    await page.getByRole('button', { name: 'How is Commits computed' }).first().click();
    const drawer = page.getByRole('dialog', { name: 'Commits' });
    await expect(drawer).toContainText('Non-merge commits');
    await expect(drawer.getByRole('link', { name: 'Read the full definition' })).toHaveAttribute(
      'href',
      '/methodology#commits',
    );
  });

  test('modules, coverage, bots and clusters have drawers too', async ({ page }) => {
    await page.goto(DASHBOARD);
    for (const name of [
      'How is Owner last active computed',
      'How is Ownership coverage computed',
      'How is this computed for Feature clusters',
    ]) {
      await expect(page.getByRole('button', { name }).first(), name).toBeVisible();
    }
    await page.getByText('Automated contributors (1)').click();
    await expect(
      page.getByRole('button', { name: 'How is Commits computed' }).last(),
    ).toBeVisible();
  });

  test('makes no requests outside the app and the avatar host', async ({ page }) => {
    const hosts = new Set<string>();
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.protocol.startsWith('http')) hosts.add(url.host);
    });
    await page.goto(DASHBOARD);
    await expect(page.locator('svg').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    for (const host of hosts) {
      expect(['localhost:3100', 'avatars.githubusercontent.com']).toContain(host);
    }
  });
});

test.describe('URL state', () => {
  test('sorting is a link: the URL changes, the order follows, a reload keeps it', async ({
    page,
  }) => {
    await page.goto(DASHBOARD);
    const first = () => peopleRows(page).first().getByRole('link').first();
    await expect(first()).toHaveText('Linus Torvalds'); // most merged PRs
    await expect(page.getByRole('columnheader', { name: /PRs merged/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );

    await page
      .getByRole('columnheader', { name: /Commits/ })
      .getByRole('link')
      .click();
    await expect(page).toHaveURL(/\?sort=commits#people$/);
    await expect(first()).toHaveText('Ada Lovelace'); // most commits
    await expect(page.getByRole('columnheader', { name: /Commits/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );

    await page
      .getByRole('columnheader', { name: /Commits/ })
      .getByRole('link')
      .click();
    await expect(page).toHaveURL(/\?sort=commits&dir=asc#people$/);
    await expect(first()).toHaveText('Frances Allen'); // fewest commits
    await page.reload();
    await expect(first()).toHaveText('Frances Allen');
  });

  test('a range changes the numbers and keeps the person colours', async ({ page }) => {
    await page.goto(DASHBOARD);
    const allCommits = await tileValue(page, 'Commits');
    const slots = async () =>
      peopleRows(page).evaluateAll((rows) =>
        rows.map((row) => [
          row.querySelector('a')?.textContent,
          row.querySelector('[data-slot]')?.getAttribute('data-slot') ?? null,
        ]),
      );
    const before = Object.fromEntries(await slots());
    expect(before['Linus Torvalds']).toBe('1');

    await page
      .getByRole('navigation', { name: 'Date range' })
      .getByRole('link', { name: '90 days' })
      .click();
    await expect(page).toHaveURL(/\?range=90d$/);
    await expect(page.getByText(/Figures cover the weeks of/)).toBeVisible();
    expect(await tileValue(page, 'Commits')).toBeLessThan(allCommits);
    const after = Object.fromEntries(await slots());
    for (const [person, slot] of Object.entries(after)) expect(before[person], person).toBe(slot);
    // Snapshot figures say so.
    await expect(page.getByText('As of HEAD').first()).toBeVisible();
    // Links keep the range.
    await expect(page.getByRole('link', { name: 'Linus Torvalds' }).first()).toHaveAttribute(
      'href',
      /\?range=90d$/,
    );
  });

  test('range links are already canonical: default parameters are left out and nothing redirects', async ({
    page,
  }) => {
    await page.goto(`${DASHBOARD}?metric=lines&sort=commits`);
    const presets = page.getByRole('navigation', { name: 'Date range' }).getByRole('link');
    await expect(presets).toHaveCount(4);
    const hrefs = await presets.evaluateAll((links) =>
      links.map((link) => link.getAttribute('href')),
    );
    expect(hrefs).toEqual([
      `${DASHBOARD}?metric=lines&sort=commits`,
      `${DASHBOARD}?range=12m&metric=lines&sort=commits`,
      `${DASHBOARD}?range=6m&metric=lines&sort=commits`,
      `${DASHBOARD}?range=90d&metric=lines&sort=commits`,
    ]);
    // Defaults (metric prs, sort prs_merged) never appear in a link.
    await page.goto(DASHBOARD);
    await expect(presets).toHaveCount(4);
    const plain = await page
      .getByRole('navigation', { name: 'Date range' })
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    expect(plain).toEqual([
      DASHBOARD,
      `${DASHBOARD}?range=12m`,
      `${DASHBOARD}?range=6m`,
      `${DASHBOARD}?range=90d`,
    ]);
    // Clicking a preset is one navigation, not a navigation plus a redirect.
    const statuses: number[] = [];
    page.on('response', (response) => {
      if (new URL(response.url()).pathname.startsWith('/r/')) statuses.push(response.status());
    });
    await page
      .getByRole('navigation', { name: 'Date range' })
      .getByRole('link', { name: '6 months' })
      .click();
    await expect(page).toHaveURL(`${DASHBOARD}?range=6m`);
    expect(statuses.filter((status) => status >= 300 && status < 400)).toEqual([]);
  });

  // The seeded run finished 2026-03-02 and its history starts in 2025-09 (packages/db seed), both
  // fixed instants rather than relative to "now". The range is a pair of calendar months, never
  // anchored to the clock, so these months stay valid and inside the history on any run date.
  const FROM_MONTH = '2026-01';
  const TO_MONTH = '2026-02';

  test('a custom month range works and is shareable', async ({ page }) => {
    await page.goto(DASHBOARD);
    // The form is a plain GET form until React attaches its handler; wait for that so this
    // exercises the client path. The no-JavaScript test below covers the fallback.
    await expect(page.locator('form[data-ready="true"]')).toBeVisible();
    await page.getByLabel('From', { exact: true }).fill(FROM_MONTH);
    await page.getByLabel('To', { exact: true }).fill(TO_MONTH);
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page).toHaveURL(new RegExp(`\\?range=${FROM_MONTH}\\.\\.${TO_MONTH}$`));
    await expect(page.getByText('Jan 2026 – Feb 2026').first()).toBeVisible();
    await page.getByLabel('From', { exact: true }).fill('2026-05');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.locator('p[role="alert"]')).toContainText('must not be after');
  });

  test.describe('without JavaScript', () => {
    test.use({ javaScriptEnabled: false });

    // The dashboard streams behind loading.tsx, which needs JavaScript to reveal the page, so the
    // form cannot be driven here. This is the request the browser sends when the GET form is
    // submitted before hydration: it must land on the canonical ?range= URL.
    test('the GET the form sends without JavaScript lands on ?range=', async ({ page }) => {
      await page.goto(`${DASHBOARD}?from=${FROM_MONTH}&to=${TO_MONTH}`);
      await expect(page).toHaveURL(new RegExp(`\\?range=${FROM_MONTH}\\.\\.${TO_MONTH}$`));
    });

    test('an invalid pair is dropped without being echoed', async ({ request }) => {
      const response = await request.get(`${DASHBOARD}?from=2026-05&to=2026-02`, {
        maxRedirects: 0,
      });
      expect(response.status()).toBe(308);
      expect(new URL(response.headers().location ?? '', response.url()).pathname).toBe(DASHBOARD);
      expect(new URL(response.headers().location ?? '', response.url()).search).toBe('');
      const valid = await request.get(`${DASHBOARD}/people?from=2026-01&to=2026-02&sort=name`, {
        maxRedirects: 0,
      });
      expect(valid.status()).toBe(308);
      expect(new URL(valid.headers().location ?? '', valid.url()).search).toBe(
        '?range=2026-01..2026-02&sort=name',
      );
    });
  });

  test('the activity measure is a link too, at least 24 px tall', async ({ page }) => {
    await page.goto(DASHBOARD);
    for (const link of await page
      .getByRole('navigation', { name: 'Activity measure' })
      .getByRole('link')
      .all()) {
      expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(24);
    }
    await page
      .getByRole('navigation', { name: 'Activity measure' })
      .getByRole('link', { name: 'Commits' })
      .click();
    await expect(page).toHaveURL(/\?metric=commits$/);
    await expect(page.getByRole('heading', { name: /Commits per week/ })).toBeVisible();
  });

  test('invalid parameters are canonicalized', async ({ page }) => {
    await page.goto(`${DASHBOARD}?range=bogus&sort=drop&dir=up&metric=pie`);
    await expect(page).toHaveURL(DASHBOARD);
    await page.goto(`${DASHBOARD}?range=all&sort=commits&dir=desc`);
    await expect(page).toHaveURL(`${DASHBOARD}?sort=commits`);
    // The default sort is implied.
    await page.goto(`${DASHBOARD}?sort=prs_merged`);
    await expect(page).toHaveURL(DASHBOARD);
  });

  test('a non-canonical query is a real 308 from the proxy, before anything streams', async ({
    request,
  }) => {
    for (const [path, location] of [
      [`${DASHBOARD}?range=bogus`, DASHBOARD],
      [`${DASHBOARD}?sort=prs_merged&range=6m`, `${DASHBOARD}?range=6m`],
      [`${DASHBOARD}/people?metric=lines`, `${DASHBOARD}/people`],
    ] as const) {
      const response = await request.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(308);
      expect(response.headers().location, path).toContain(location);
    }
    const fine = await request.get(`${DASHBOARD}?range=6m`, { maxRedirects: 0 });
    expect(fine.status()).toBe(200);
  });

  test('a renamed repository answers its old address with a 308 and keeps the query', async ({
    request,
  }) => {
    const response = await request.get('/r/demo/shiplog-demo-legacy/people?sort=name', {
      maxRedirects: 0,
    });
    expect(response.status()).toBe(308);
    expect(response.headers().location).toContain('/r/demo/shiplog-demo/people?sort=name');
    const root = await request.get('/r/demo/shiplog-demo-legacy', { maxRedirects: 0 });
    expect(root.status()).toBe(308);
  });

  test('an unknown repository shows the not-analyzed page', async ({ page }) => {
    await page.goto('/r/nobody/never-analyzed');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      'has not been analyzed yet',
    );
  });
});

test.describe('charts', () => {
  test('the activity chart has a working table view, by keyboard', async ({ page }) => {
    await page.goto(DASHBOARD);
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Activity' }) });
    const chart = card.getByRole('img').first();
    await expect(chart.locator('svg')).toBeVisible();
    const table = card.getByRole('table', { name: 'Merged PRs per week' });
    await expect(table).toBeHidden();
    await card.getByRole('button', { name: 'Table' }).focus();
    await page.keyboard.press('Enter');
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Linus Torvalds' })).toBeVisible();
    await card.getByRole('button', { name: 'Chart' }).click();
    await expect(table).toBeHidden();
  });

  test('the modules treemap has a table view listing every module', async ({ page }) => {
    await page.goto(DASHBOARD);
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Areas' }) });
    await card.getByRole('button', { name: 'Table' }).first().click();
    const table = card.getByRole('table', { name: /Modules with size/ });
    await expect(table.getByRole('link', { name: 'packages/core' })).toBeVisible();
    await expect(table.getByRole('link', { name: 'packages/legacy' })).toBeVisible();
    await expect(table.getByText('Orphaned')).toBeVisible();
  });

  test('the module cards always say they are a snapshot, and that a range does not apply', async ({
    page,
  }) => {
    const modules = (page: Page) =>
      page.locator('section', {
        has: page.getByRole('heading', { name: 'Modules by size and top owner' }),
      });
    await page.goto(DASHBOARD);
    await expect(page.locator('#knowledge-risk')).toBeVisible();
    await expect(modules(page).getByText('As of HEAD', { exact: true })).toHaveCount(2);
    await expect(page.getByText(/and do not follow the selected range/)).toBeHidden();
    await page.goto(`${DASHBOARD}?range=90d`);
    // One badge on the treemap card and one on the knowledge-risk card, each with its sentence.
    await expect(modules(page).getByText('As of HEAD', { exact: true })).toHaveCount(2);
    await expect(
      page.locator('#knowledge-risk').getByText('As of HEAD', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Modules are a snapshot of the code at HEAD/)).toBeVisible();
    await expect(page.locator('#knowledge-risk').getByText(/snapshot at HEAD/)).toBeVisible();
  });

  test('clicking a treemap tile opens that module', async ({ page }) => {
    await page.goto(DASHBOARD);
    const chart = page.getByRole('img', { name: /Modules by lines of code/ });
    await expect(chart.locator('svg')).toBeVisible();
    await chart.scrollIntoViewIfNeeded();
    const box = await chart.boundingBox();
    if (!box) throw new Error('treemap has no box');
    // packages/core is the largest module, drawn first at the left edge.
    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.5);
    await expect(page).toHaveURL(/\/r\/demo\/shiplog-demo\/areas\/packages\/core$/);
  });
});

test.describe('accessibility', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test.describe(scheme, () => {
      test.use({ colorScheme: scheme });

      test('dashboard has no serious violations', async ({ page }) => {
        await page.goto(DASHBOARD);
        await expect(page.locator('div[role="img"] svg').first()).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });

      test('dashboard with the table views and a range has none', async ({ page }) => {
        await page.goto(`${DASHBOARD}?range=90d&metric=commits`);
        await page.getByRole('button', { name: 'Table' }).first().click();
        await page.getByRole('button', { name: 'Table' }).nth(1).click();
        expect(await seriousViolations(page)).toEqual([]);
      });

      test('people page has none', async ({ page }) => {
        await page.goto(`${DASHBOARD}/people`);
        await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });
    });
  }

  test('the keyboard reaches refresh, the range, sort headers and the drawer', async ({ page }) => {
    await page.goto(DASHBOARD);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    const reached = new Set<string>();
    for (let presses = 0; presses < 80; presses += 1) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(
        () => document.activeElement?.textContent?.trim().slice(0, 40) ?? '',
      );
      reached.add(label);
    }
    for (const wanted of ['Refresh', '90 days', 'Apply', 'Commits']) {
      expect(
        [...reached].some((label) => label.includes(wanted)),
        wanted,
      ).toBe(true);
    }
    // The focus ring is visible on a focused control.
    await page
      .getByRole('navigation', { name: 'Date range' })
      .getByRole('link', { name: '6 months' })
      .focus();
    await expect(page.getByRole('link', { name: '6 months' })).toHaveCSS('outline-style', 'solid');
    // Sorting works from the keyboard: Enter on a header link.
    await page
      .getByRole('columnheader', { name: /Active weeks/ })
      .getByRole('link')
      .focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/sort=active_weeks/);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test('nothing overflows the page and the content stays reachable', async ({ page }) => {
    await page.goto(DASHBOARD);
    await expect(page.getByRole('heading', { level: 3, name: 'Commits' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    // The wide people table scrolls inside its own region.
    const region = page.locator('[data-scroll-region]').first();
    expect(await region.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(peopleRows(page).first().getByRole('link').first()).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test('the people page fits too', async ({ page }) => {
    await page.goto(`${DASHBOARD}/people`);
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  });
});

test.describe('people page', () => {
  test('lists everyone in grouped columns, filters, sorts via the URL and sets bots apart', async ({
    page,
  }) => {
    await page.goto(`${DASHBOARD}/people`);
    for (const group of ['Code', 'Delivery', 'Collaboration', 'Sustainability']) {
      await expect(page.getByRole('columnheader', { name: group, exact: true })).toBeVisible();
    }
    const rows = page.locator('#people-table tbody tr[data-filter]');
    await expect(rows).toHaveCount(11);
    await expect(page.getByLabel('Filter by name or login')).toHaveAttribute('data-ready', 'true');
    await page.getByLabel('Filter by name or login').fill('grace');
    await expect(rows.locator(':scope:visible')).toHaveCount(1);
    await expect(page.getByRole('status')).toHaveText('Showing 1 of 11');
    await page.getByLabel('Filter by name or login').fill('');

    await page
      .getByRole('columnheader', { name: /^Person/ })
      .getByRole('link')
      .click();
    await expect(page).toHaveURL(/people\?sort=name$/);
    await expect(rows.first().getByRole('link').first()).toHaveText('Ada Lovelace');

    await page.getByText('Automated contributors (1)').click();
    await expect(page.getByRole('link', { name: 'dependabot[bot]' })).toBeVisible();
    await expect(page.getByText('Bot', { exact: true })).toBeVisible();
  });

  test('shows the run header, warnings and the sampled-ownership notice like the dashboard', async ({
    page,
  }) => {
    await page.goto(`${DASHBOARD}/people`);
    await expect(page.getByText('Data as of Mar 2, 2026')).toBeVisible();
    await expect(page.getByText('2 notes about this analysis')).toBeVisible();
    await expect(page.getByText('Estimated from 64% of lines')).toBeVisible();
    await expect(page.getByText('No GitHub account matched')).toBeVisible();
  });

  test('range-aware reach: authors reviewed follows the range', async ({ page }) => {
    await page.goto(`${DASHBOARD}/people?sort=authors_reviewed`);
    await expect(page.getByRole('columnheader', { name: /Authors reviewed/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    await page.goto(`${DASHBOARD}/people?range=90d&sort=authors_reviewed`);
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
    await expect(page.getByText(/active in the weeks of/)).toBeVisible();
  });
});

// These change the demo repository's runs, so they run last and put them back.
test.describe('refresh states', () => {
  test('a failed refresh keeps showing the live run with a notice, an active one links to progress', async ({
    page,
  }) => {
    let runId: string | null = null;
    try {
      await page.goto(DASHBOARD);
      await page.getByRole('button', { name: 'Refresh' }).click();
      await page.waitForURL(/\/analyzing\?run=/);
      runId = new URL(page.url()).searchParams.get('run');
      if (!runId) throw new Error('no run id');

      // Active run with live data: the dashboard stays, Refresh is disabled, progress is linked.
      for (const path of [DASHBOARD, `${DASHBOARD}/people`, `${DASHBOARD}/people/ada-l`]) {
        await page.goto(path);
        await expect(page.getByText('A refresh is in progress.')).toBeVisible();
        await expect(page.getByText(/Data as of Mar 2, 2026/)).toBeVisible();
      }
      await page.goto(DASHBOARD);
      await expect(page.getByRole('heading', { level: 1 })).toContainText('demo/shiplog-demo');
      await expect(page.getByRole('button', { name: 'Refresh' })).toBeDisabled();
      await page.getByRole('link', { name: 'View progress' }).click();
      await expect(page).toHaveURL(new RegExp(`/analyzing\\?run=${runId}`));

      await updateRun(db, runId, {
        status: 'failed',
        errorCode: 'GITHUB_UNAVAILABLE',
        finishedAt: new Date(),
      });
      await page.goto(DASHBOARD);
      await expect(page.getByText('Latest refresh failed:')).toBeVisible();
      await expect(page.getByText('Data as of Mar 2, 2026')).toBeVisible();
      await expect(page.getByRole('heading', { level: 3, name: 'Commits' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      // The people page shows the same live data, as-of line, warnings and the failed notice.
      await page.goto(`${DASHBOARD}/people`);
      await expect(page.getByText('Latest refresh failed:')).toBeVisible();
      await expect(page.getByText('Data as of Mar 2, 2026')).toBeVisible();
      await expect(page.getByText('2 notes about this analysis')).toBeVisible();
      await expect(page.getByText('Estimated from 64% of lines')).toBeVisible();
      await page.getByRole('button', { name: /Data as of/ }).click();
      await expect(page.getByRole('dialog', { name: 'Run details' })).toBeVisible();
      await page.keyboard.press('Escape');

      // So does a person's profile.
      await page.goto(`${DASHBOARD}/people/ada-l`);
      await expect(page.getByText('Latest refresh failed:')).toBeVisible();
      await expect(page.getByText('Data as of Mar 2, 2026')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    } finally {
      if (runId) await deleteRun(db, runId);
    }
  });
});
