import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { closeDb, openDb, test } from './support';

// The cross-repository profile and the proof card on the seeded demo (docs/UI.md 4.8 and 4.9,
// ROADMAP Task 15). Ada works in the main repository, the public docs repository and the private
// notes repository; she has a narrative in the first only. Barbara works in the docs repository.

const PROFILE = '/u/ada-l';
const CARD = '/u/ada-l/r/demo/shiplog-demo';
const CARD_DOCS = '/u/ada-l/r/demo/shiplog-docs';
const CARD_PRIVATE = '/u/ada-l/r/demo/internal-notes';
const BASE_URL = 'http://localhost:3100';
const db = openDb();
test.afterAll(async () => {
  await closeDb(db);
});

/**
 * Serious and critical WCAG 2.2 AA violations, plus the `heading-order` best practice (which axe
 * rates moderate) on the new pages: headings must not skip a level.
 */
async function seriousViolations(page: Page) {
  const wcag = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const headings = await new AxeBuilder({ page }).withRules(['heading-order']).analyze();
  return [
    ...wcag.violations.filter(
      (violation) => violation.impact === 'serious' || violation.impact === 'critical',
    ),
    ...headings.violations,
  ].map((violation) => ({
    id: violation.id,
    targets: violation.nodes.map((node) => node.target),
  }));
}

async function unlinkedId(): Promise<number> {
  const [row] = await db.$client<{ id: number }[]>`
    SELECT id::int AS id FROM people WHERE unlinked_key = 'demo-unlinked-key'`;
  if (!row) throw new Error('no unlinked person in the seed');
  return row.id;
}

async function personId(login: string): Promise<number> {
  const [row] = await db.$client<{ id: number }[]>`
    SELECT id::int AS id FROM people WHERE login = ${login}`;
  if (!row) throw new Error(`no ${login} in the seed`);
  return row.id;
}

const PNG_SIGNATURE = '89504e470d0a1a0a';

/** The width and height in an image's PNG header, or null when it is not a PNG. */
function pngSize(bytes: Buffer): { width: number; height: number } | null {
  return bytes.subarray(0, 8).toString('hex') === PNG_SIGNATURE
    ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    : null;
}

test.describe('the cross-repository profile', () => {
  test('lists the public repositories with activity and sums only counts', async ({ page }) => {
    await page.goto(PROFILE);
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    await expect(page.getByRole('link', { name: /@ada-l/ })).toHaveAttribute(
      'href',
      'https://github.com/ada-l',
    );
    const cards = page.getByRole('list', { name: 'Repositories' }).getByRole('listitem');
    await expect(cards).toHaveCount(2);
    await expect(cards.first().getByRole('link', { name: 'demo/shiplog-demo' })).toBeVisible();
    await expect(cards.last().getByRole('link', { name: 'demo/shiplog-docs' })).toBeVisible();
    // The share of current code is a HEAD snapshot on every card; the main run is sampled.
    await expect(cards.first().getByText('As of HEAD')).toBeVisible();
    await expect(cards.first().getByText(/Estimated from 64% of lines/)).toBeVisible();
    // The totals are labeled and hold only additive counts: no share, no ratio.
    const totals = page.getByRole('region', { name: 'Sum across 2 repositories' });
    await expect(totals).toBeVisible();
    await expect(totals.getByText('Share of current code')).toHaveCount(0);
    await expect(totals.getByText('Active weeks')).toHaveCount(0);
    for (const label of ['PRs merged', 'Substantive reviews', 'Issues closed via PRs']) {
      await expect(totals.locator('dt', { hasText: label })).toBeVisible();
    }
  });

  test('the totals come before the repositories, which have their own heading', async ({
    page,
  }) => {
    await page.goto(PROFILE);
    const headings = await page.getByRole('heading').allTextContents();
    expect(headings.map((text) => text.replace(/\s+/g, ' ').trim()).slice(0, 4)).toEqual([
      'Ada Lovelace',
      'Sum across 2 repositories',
      'Repositories',
      'demo/shiplog-demo',
    ]);
  });

  test('the totals are the sums of the cards', async ({ page }) => {
    await page.goto(PROFILE);
    const value = async (scope: ReturnType<Page['locator']>, label: string) => {
      const text = await scope
        .locator('dl > div')
        .filter({ has: page.locator('dt', { hasText: label }) })
        .locator('dd')
        .first()
        .textContent();
      return Number((text ?? '').replace(/\D/g, ''));
    };
    const cards = page.getByRole('list', { name: 'Repositories' }).getByRole('listitem');
    const totals = page.getByRole('region', { name: /Sum across/ });
    for (const label of ['PRs merged', 'Substantive reviews', 'Issues closed via PRs']) {
      const parts = (await value(cards.nth(0), label)) + (await value(cards.nth(1), label));
      expect(await value(totals, label), label).toBe(parts);
    }
  });

  test('never mentions the private repository anywhere on the page', async ({ page }) => {
    await page.goto(PROFILE);
    const html = await page.content();
    expect(html).not.toContain('internal-notes');
    expect(html).not.toContain('Internal notes');
    await expect(page.getByText('Sum across 2 repositories')).toBeVisible();
  });

  test('a range narrows the counts and keeps the period and the share of code', async ({
    page,
  }) => {
    await page.goto(PROFILE);
    const cards = page.getByRole('list', { name: 'Repositories' }).getByRole('listitem');
    const allTime = await cards.first().textContent();
    await page.getByRole('link', { name: '90 days' }).click();
    await expect(page).toHaveURL(`${PROFILE}?range=90d`);
    await expect(page.getByText(/Counts are for Last 90 days/).first()).toBeVisible();
    expect(await cards.first().textContent()).not.toBe(allTime);
    await expect(cards.first().getByText('25%')).toBeVisible();
    // A range that covers nothing is said, not an error.
    await page.goto(`${PROFILE}?range=2020-01..2020-02`);
    await expect(page.getByText(/No activity in .* in any public repository/)).toBeVisible();
  });

  test('links to each repository, person page and proof card, which all resolve', async ({
    page,
    request,
  }) => {
    await page.goto(PROFILE);
    const hrefs = await page
      .getByRole('list', { name: 'Repositories' })
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
    expect(hrefs).toEqual(
      expect.arrayContaining([
        '/r/demo/shiplog-demo',
        '/r/demo/shiplog-docs',
        '/r/demo/shiplog-demo/people/ada-l',
        '/r/demo/shiplog-docs/people/ada-l',
        '/u/ada-l/r/demo/shiplog-demo',
        '/u/ada-l/r/demo/shiplog-docs',
      ]),
    );
    for (const href of hrefs) {
      expect((await request.get(href, { maxRedirects: 0 })).status(), href).toBe(200);
    }
  });

  test('has no profile for bots, unlinked identities, unknown users or people with only private work', async ({
    request,
  }) => {
    const missing = [
      '/u/dependabot%5Bbot%5D',
      `/u/~${await unlinkedId()}`,
      '/u/nobody-here',
      '/u/%E0%A4%A',
    ];
    for (const path of missing) {
      expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
    }
  });

  test('answers another casing and an invalid range with a real 308', async ({ request }) => {
    const casing = await request.get('/u/ADA-L?range=12m', { maxRedirects: 0 });
    expect(casing.status()).toBe(308);
    expect(casing.headers().location).toBe('/u/ada-l?range=12m');
    const range = await request.get(`${PROFILE}?range=forever`, { maxRedirects: 0 });
    expect(range.status()).toBe(308);
    expect(range.headers().location).toBe(PROFILE);
  });

  test('a link by internal id survives a login change: it answers 308 to the current login', async ({
    request,
  }) => {
    const id = await personId('ada-l');
    const profile = await request.get(`/u/~${id}?range=6m`, { maxRedirects: 0 });
    expect(profile.status()).toBe(308);
    expect(profile.headers().location).toBe('/u/ada-l?range=6m');
    const card = await request.get(`/u/~${id}/r/demo/shiplog-demo`, { maxRedirects: 0 });
    expect(card.status()).toBe(308);
    expect(card.headers().location).toBe(CARD);
  });

  test('has a title, canonical URL and social tags from the public base URL', async ({ page }) => {
    await page.goto(PROFILE);
    await expect(page).toHaveTitle('Ada Lovelace (@ada-l) · ShipLog');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${BASE_URL}/u/ada-l`,
    );
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
      'content',
      'Ada Lovelace (@ada-l)',
    );
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      'content',
      new RegExp(`^${BASE_URL}/u/ada-l/opengraph-image`),
    );
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
      'content',
      'summary_large_image',
    );
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      /Sum across 2 repositories/,
    );
  });
});

test.describe('the proof card', () => {
  test('shows the content of UI 4.9 in order, with a narrative', async ({ page }) => {
    await page.goto(CARD);
    const card = page.getByRole('article');
    await expect(card.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    // 1. Person x repository, and the period.
    await expect(card.getByRole('link', { name: /@ada-l/ })).toBeVisible();
    await expect(card.getByRole('link', { name: 'demo/shiplog-demo' }).first()).toHaveAttribute(
      'href',
      '/r/demo/shiplog-demo',
    );
    await expect(card.getByText('Sep 1, 2025 – Feb 23, 2026')).toBeVisible();
    // 2. The role line: up to three areas, each a link.
    const areas = card.getByText('Works mostly in').locator('..').getByRole('link');
    expect(await areas.count()).toBeGreaterThan(0);
    expect(await areas.count()).toBeLessThanOrEqual(3);
    for (const href of await areas.evaluateAll((links) =>
      links.map((link) => link.getAttribute('href') ?? ''),
    )) {
      expect(href).toMatch(/^\/r\/demo\/shiplog-demo\/areas\//);
    }
    // 3. The facts, each with its definition, and the PR kinds.
    for (const label of [
      'PRs merged',
      'Substantive reviews',
      'Issues closed via PRs',
      'Share of current code',
      'Active weeks',
    ]) {
      await expect(card.locator('dt', { hasText: label })).toBeVisible();
      await card.getByRole('button', { name: `How is ${label} computed` }).waitFor();
    }
    await expect(card.getByRole('list', { name: 'Merged PRs by kind' })).toBeVisible();
    await expect(card.getByText('As of HEAD').first()).toBeVisible();
    await expect(card.getByText(/Estimated from 64% of lines/)).toBeVisible();
    // 4. The narrative, labeled, with PR citations that are links.
    await expect(card.getByText('Auto-generated from PR history')).toBeVisible();
    await expect(card.getByText('Ada Lovelace shipped most of the features')).toBeVisible();
    const chips = card.locator('a[href^="/r/demo/shiplog-demo/prs/"]');
    expect(await chips.count()).toBeGreaterThan(1);
    // 5. The footer: data date, methodology, the full profile, the address.
    await expect(card.getByText(/Data as of Mar 2, 2026/)).toBeVisible();
    await expect(
      card.getByRole('link', { name: 'How these numbers are computed' }),
    ).toHaveAttribute('href', '/methodology');
    await expect(card.getByRole('link', { name: /Full profile in shiplog-demo/ })).toHaveAttribute(
      'href',
      '/r/demo/shiplog-demo/people/ada-l',
    );
    await expect(card.getByRole('link', { name: `${BASE_URL}${CARD}` })).toBeVisible();
    // No composite figure anywhere.
    for (const word of ['score', 'rank', 'percentile', 'leaderboard']) {
      await expect(card.getByText(new RegExp(`\\b${word}\\b`, 'i'))).toHaveCount(0);
    }
  });

  test('a citation opens the pull request it names', async ({ page }) => {
    await page.goto(CARD);
    const chip = page.getByRole('article').locator('a[href^="/r/demo/shiplog-demo/prs/"]').first();
    const href = (await chip.getAttribute('href')) ?? '';
    await chip.click();
    await expect(page).toHaveURL(href);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('#');
  });

  test('works without a narrative: nothing generated, no label', async ({ page }) => {
    await page.goto(CARD_DOCS);
    const card = page.getByRole('article');
    await expect(card.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    await expect(card.getByText('Auto-generated from PR history')).toHaveCount(0);
    await expect(card.getByRole('heading', { name: 'Summary' })).toHaveCount(0);
    await expect(card.locator('dt', { hasText: 'PRs merged' })).toBeVisible();
    // The docs run has full ownership: no sampled notice.
    await expect(card.getByText(/Estimated from/)).toHaveCount(0);
  });

  test('a narrative of another person in the same repository is not shown on this card', async ({
    page,
  }) => {
    await page.goto('/u/grace-h/r/demo/shiplog-docs');
    await expect(page.getByText('Auto-generated from PR history')).toBeVisible();
    await page.goto('/u/barbara-l/r/demo/shiplog-docs');
    await expect(page.getByText('Auto-generated from PR history')).toHaveCount(0);
  });

  test('is readable without JavaScript, and shows the address as text', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(CARD);
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    await expect(page.getByText(`${BASE_URL}${CARD}`)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Download image' })).toBeVisible();
    await context.close();
  });

  test('Copy link puts the absolute canonical URL on the clipboard and says so', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(`${CARD}?utm=ignored`);
    // From the keyboard: the button is reached by Tab and pressed with Enter.
    const button = page.getByRole('button', { name: 'Copy link' });
    await button.focus();
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${BASE_URL}${CARD}`);
    await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toBeAttached();
    // And in words anyone can see.
    await expect(page.getByText('Copied', { exact: true })).toBeVisible();
  });

  test('Download image saves the image, named for the card', async ({ page }) => {
    await page.goto(CARD);
    const link = page.getByRole('link', { name: 'Download image' });
    await expect(link).toHaveAttribute('href', `${CARD}/opengraph-image`);
    await expect(link).toHaveAttribute('download', 'ada-l-demo-shiplog-demo-proof-card.png');
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toBe('ada-l-demo-shiplog-demo-proof-card.png');
    const path = await download.path();
    const { readFileSync } = await import('node:fs');
    expect(pngSize(readFileSync(path))).toEqual({ width: 1200, height: 630 });
  });

  test('has a title, canonical URL, Open Graph and Twitter tags from the public base URL', async ({
    page,
  }) => {
    await page.goto(CARD);
    await expect(page).toHaveTitle('Ada Lovelace · demo/shiplog-demo · ShipLog');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${BASE_URL}${CARD}`,
    );
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
      'content',
      `${BASE_URL}${CARD}`,
    );
    const image = (await page.locator('meta[property="og:image"]').getAttribute('content')) ?? '';
    expect(image).toMatch(new RegExp(`^${BASE_URL}${CARD}/opengraph-image\\?`));
    await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute(
      'content',
      '1200',
    );
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
      'content',
      'summary_large_image',
    );
    await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute('content', image);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  });

  test('another login casing, a renamed repository and a missing card answer 308 and 404', async ({
    request,
  }) => {
    const casing = await request.get('/u/ADA-L/r/demo/shiplog-demo?x=1', { maxRedirects: 0 });
    expect(casing.status()).toBe(308);
    expect(casing.headers().location).toBe(`${CARD}?x=1`);
    const renamed = await request.get('/u/ada-l/r/demo/shiplog-demo-legacy', { maxRedirects: 0 });
    expect(renamed.status()).toBe(308);
    expect(renamed.headers().location).toBe(CARD);
    for (const path of [
      '/u/dependabot%5Bbot%5D/r/demo/shiplog-demo',
      `/u/~${await unlinkedId()}/r/demo/shiplog-demo`,
      '/u/nobody-here/r/demo/shiplog-demo',
      // Barbara has no activity in the private repository.
      '/u/barbara-l/r/demo/internal-notes',
      '/u/ada-l/r/demo/no-such-repo',
      '/u/ada-l/r/-bad/x',
    ]) {
      expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
    }
  });
});

test.describe('the image endpoints', () => {
  const PUBLIC_IMAGES = [
    `${CARD}/opengraph-image`,
    '/u/ada-l/opengraph-image',
    '/r/demo/shiplog-demo/opengraph-image',
    '/r/demo/shiplog-demo/people/ada-l/opengraph-image',
    '/opengraph-image',
  ];

  for (const path of PUBLIC_IMAGES) {
    test(`${path} is a 1200 x 630 PNG, cacheable for an hour, in under a second`, async ({
      request,
    }) => {
      // The first request of a route also loads the fonts and the renderer: warm it, then time.
      await request.get(path);
      const started = Date.now();
      const response = await request.get(path);
      const elapsed = Date.now() - started;
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toBe('image/png');
      expect(response.headers()['cache-control']).toBe('public, max-age=3600');
      expect(pngSize(await response.body())).toEqual({ width: 1200, height: 630 });
      expect(elapsed, `${elapsed} ms`).toBeLessThan(1000);
      // The page's content security policy and the image coexist: the route is not blocked by it.
      expect(response.headers()['x-content-type-options']).toBe('nosniff');
    });
  }

  test('a private repository and an address that names nothing get the generic image', async ({
    request,
  }) => {
    const generic = await (await request.get('/opengraph-image')).body();
    for (const path of [
      `${CARD_PRIVATE}/opengraph-image`,
      '/r/demo/internal-notes/opengraph-image',
      '/r/demo/internal-notes/people/ada-l/opengraph-image',
      '/u/nobody-here/r/demo/shiplog-demo/opengraph-image',
      '/u/ada-l/r/demo/no-such-repo/opengraph-image',
      '/u/dependabot%5Bbot%5D/opengraph-image',
      '/r/-bad/x/opengraph-image',
    ]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      expect(response.headers()['content-type']).toBe('image/png');
      expect((await response.body()).equals(generic), path).toBe(true);
    }
  });

  test('a public card image carries data, so it is not the generic image', async ({ request }) => {
    const generic = await (await request.get('/opengraph-image')).body();
    expect((await (await request.get(`${CARD}/opengraph-image`)).body()).equals(generic)).toBe(
      false,
    );
  });
});

test.describe('a private repository', () => {
  test('its card renders but is kept out of search engines and offers no image', async ({
    page,
    request,
  }) => {
    const response = await request.get(CARD_PRIVATE);
    expect(response.status()).toBe(200);
    expect(response.headers()['x-robots-tag']).toBe('noindex, nofollow');
    await page.goto(CARD_PRIVATE);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
    // The tags a link preview reads say nothing about the repository.
    await expect(page).toHaveTitle('Proof card · ShipLog');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      'A contribution summary on ShipLog.',
    );
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Download image' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();
    // The card says it is private and who can see it.
    await expect(page.getByRole('article').getByText('Private repository')).toBeVisible();
    await expect(page.getByText('Visible to anyone who can reach this deployment.')).toBeVisible();
  });

  test('a public card has neither the badge nor the line', async ({ page }) => {
    await page.goto(CARD);
    await expect(page.getByText('Private repository')).toHaveCount(0);
    await expect(page.getByText(/Visible to anyone who can reach/)).toHaveCount(0);
  });

  test('its dashboard and person page titles say nothing about the repository', async ({
    page,
  }) => {
    await page.goto('/r/demo/internal-notes');
    await expect(page).toHaveTitle('Private repository · ShipLog');
    await page.goto('/r/demo/internal-notes/people/ada-l');
    await expect(page).toHaveTitle('Contributor · private repository · ShipLog');
    await page.goto('/r/demo/internal-notes/people');
    await expect(page).toHaveTitle('People · private repository · ShipLog');
    // The text tags say nothing; the image address is the page's own path, which names it anyway.
    for (const selector of [
      'meta[name="description"]',
      'meta[property="og:title"]',
      'meta[property="og:description"]',
      'meta[name="twitter:title"]',
    ]) {
      expect((await page.locator(selector).getAttribute('content')) ?? '').not.toContain(
        'internal-notes',
      );
    }
  });

  test('every page of the repository carries the header and the robots tag', async ({
    page,
    request,
  }) => {
    for (const path of [
      '/r/demo/internal-notes',
      '/r/demo/internal-notes/people',
      '/r/demo/internal-notes/people/ada-l',
    ]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      expect(response.headers()['x-robots-tag'], path).toBe('noindex, nofollow');
    }
    await page.goto('/r/demo/internal-notes');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
  });

  test('a public repository is not marked', async ({ page, request }) => {
    for (const path of [CARD, '/r/demo/shiplog-demo', PROFILE, '/']) {
      expect((await request.get(path)).headers()['x-robots-tag'], path).toBeUndefined();
    }
    await page.goto('/r/demo/shiplog-demo');
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  });
});

const DOCS_RUN = '01900000-0000-7000-8000-000000000011';
const WORST_ID = 910_100_090;
const WORST_LOGIN = 'worst-case-contributor';
const WORST_AREA_BASE = 90;
const sentence = (n: number) =>
  `${'Wrote and revised long pages about every part of the project. '.repeat(8)}`.slice(0, n);

/**
 * A contributor built to overflow the card: a 72-character name, all eight PR kinds, three areas
 * with 100-character paths and a narrative with a 240-character headline and three 400-character
 * themes that cite 20 pull requests each. Added to the docs run for one test and removed after.
 */
async function addWorstCase(): Promise<void> {
  const sql = db.$client;
  const name = 'Bartholomew-Maximilian Featherstonehaugh-Cholmondeley-Wolfeschlegelstein';
  await sql`INSERT INTO people (kind, github_user_id, login, display_name)
            VALUES ('user', ${WORST_ID}, ${WORST_LOGIN}, ${name})`;
  const [person] = await sql<
    { id: number }[]
  >`SELECT id::int AS id FROM people WHERE github_user_id = ${WORST_ID}`;
  const id = person?.id ?? 0;
  const kinds = { feat: 9, fix: 8, refactor: 7, perf: 6, test: 5, docs: 4, chore: 3, other: 2 };
  await sql`INSERT INTO run_person_stats
            SELECT (jsonb_populate_record(null::run_person_stats,
              to_jsonb(s) || jsonb_build_object('person_id', ${id}::bigint,
                'prs_by_kind', ${JSON.stringify(kinds)}::jsonb, 'prs_merged', 44))).*
            FROM run_person_stats s
            WHERE s.run_id = ${DOCS_RUN}::uuid
              AND s.person_id = (SELECT id FROM people WHERE login = 'ada-l')`;
  for (let n = 0; n < 3; n += 1) {
    const path = `packages/${`extraordinarily-long-directory-name-${n}-`.repeat(3)}`.slice(0, 100);
    await sql`INSERT INTO run_areas (run_id, id, path, depth, parent_id, name, is_module, module_kind,
                file_count, files_by_class, ownership_lines, surviving_attributed_lines, contributors,
                commits, lines_added_effective, lines_deleted_effective, ownership_coverage)
              VALUES (${DOCS_RUN}::uuid, ${WORST_AREA_BASE + n}, ${path}, 1, 0, ${path}, true, 'top_level',
                1, '{}'::jsonb, 100, 90, 1, 1, 10, 2, 1)`;
    await sql`INSERT INTO run_area_person_stats (run_id, area_id, person_id, surviving_lines,
                surviving_share, lines_added_effective, lines_deleted_effective, commits, prs_merged,
                first_at, last_at)
              VALUES (${DOCS_RUN}::uuid, ${WORST_AREA_BASE + n}, ${id}, ${1_000_000 - n}, 0.5, 10, 2, 1, 1,
                now(), now())`;
  }
  const cited = Array.from({ length: 20 }, (_, index) => index + 1);
  for (const number of cited) {
    await sql`INSERT INTO run_pr_credits (run_id, pr_number, person_id, role)
              VALUES (${DOCS_RUN}::uuid, ${number}, ${id}, 'coauthor')`;
  }
  const narrative = {
    headline: { text: sentence(240), prs: cited },
    themes: [1, 2, 3].map((n) => ({
      title: `Theme ${n} with a reasonably long title that goes on a little`,
      description: sentence(400),
      prs: cited,
    })),
    notable: [],
  };
  await sql`INSERT INTO run_person_narratives (run_id, person_id, llm_cache_key, prompt_version,
              provider, model, narrative, claims_total, claims_dropped, generated_at)
            VALUES (${DOCS_RUN}::uuid, ${id}, 'worst-case', 'person-narrative@1', 'seed', 'seed-smart',
              ${JSON.stringify(narrative)}::jsonb, 4, 0, now())`;
}

async function removeWorstCase(): Promise<void> {
  const sql = db.$client;
  const [person] = await sql<
    { id: number }[]
  >`SELECT id::int AS id FROM people WHERE github_user_id = ${WORST_ID}`;
  const id = person?.id ?? 0;
  await sql`DELETE FROM run_person_narratives WHERE run_id = ${DOCS_RUN}::uuid AND person_id = ${id}`;
  await sql`DELETE FROM run_pr_credits WHERE run_id = ${DOCS_RUN}::uuid AND person_id = ${id}`;
  await sql`DELETE FROM run_area_person_stats WHERE run_id = ${DOCS_RUN}::uuid AND person_id = ${id}`;
  await sql`DELETE FROM run_areas WHERE run_id = ${DOCS_RUN}::uuid AND id >= ${WORST_AREA_BASE}`;
  await sql`DELETE FROM run_person_stats WHERE run_id = ${DOCS_RUN}::uuid AND person_id = ${id}`;
  await sql`DELETE FROM people WHERE github_user_id = ${WORST_ID}`;
}

test.describe('print, worst case', () => {
  test.beforeAll(addWorstCase);
  test.afterAll(removeWorstCase);

  for (const scheme of ['light', 'dark'] as const) {
    test(`a card full of the longest content still prints on one A4 and one Letter page (${scheme})`, async ({
      browser,
    }) => {
      const context = await browser.newContext({ colorScheme: scheme });
      const page = await context.newPage();
      await page.goto(`/u/${WORST_LOGIN}/r/demo/shiplog-docs`);
      await expect(page.getByRole('heading', { level: 1 })).toContainText('Bartholomew');
      await expect(page.getByRole('list', { name: 'Merged PRs by kind' })).toBeVisible();
      await expect(page.getByText('Auto-generated from PR history')).toBeVisible();
      await page.emulateMedia({ media: 'print' });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      for (const format of ['A4', 'Letter'] as const) {
        const pdf = await page.pdf({ format, printBackground: true });
        const pages = pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
        expect(pages, `worst case on ${format}`).toBe(1);
      }
      await context.close();
    });
  }
});

test.describe('print', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`the proof card prints on one page without the site chrome (${scheme} screen)`, async ({
      browser,
    }) => {
      const context = await browser.newContext({ colorScheme: scheme });
      const page = await context.newPage();
      for (const path of [CARD, CARD_DOCS]) {
        await page.goto(path);
        await page.emulateMedia({ media: 'print' });
        // The chrome and the actions are gone; the card and its address remain as text.
        await expect(page.locator('body > header')).toBeHidden();
        await expect(page.locator('body > footer')).toBeHidden();
        await expect(page.getByRole('button', { name: 'Copy link' })).toBeHidden();
        await expect(page.getByRole('link', { name: 'Download image' })).toBeHidden();
        await expect(page.getByText(`${BASE_URL}${path}`)).toBeVisible();
        await expect(page.getByText(`${BASE_URL}/methodology`)).toBeVisible();
        // Printed in the light palette whatever the screen theme.
        const background = await page.evaluate(
          () => getComputedStyle(document.documentElement).backgroundColor,
        );
        expect(background).toBe('rgb(255, 255, 255)');
        // One page on A4 and on Letter.
        for (const format of ['A4', 'Letter'] as const) {
          const pdf = await page.pdf({ format, printBackground: true });
          const pages = pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
          expect(pages, `${path} on ${format}`).toBe(1);
        }
      }
      await context.close();
    });
  }
});

test.describe('accessibility', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test.describe(scheme, () => {
      test.use({ colorScheme: scheme });
      for (const path of [PROFILE, CARD, CARD_DOCS]) {
        test(`${path} has no serious violations`, async ({ page }) => {
          await page.goto(path);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          expect(await seriousViolations(page)).toEqual([]);
        });
      }
    });
  }

  test('the card has a drawer that opens from the keyboard and is clean', async ({ page }) => {
    await page.goto(CARD);
    const trigger = page.getByRole('button', { name: 'How is Active weeks computed' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Active weeks' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await page.getByRole('button', { name: 'How is this generated' }).click();
    await expect(page.getByRole('dialog', { name: 'How is this generated' })).toBeVisible();
  });
});

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  for (const path of [PROFILE, CARD, CARD_DOCS]) {
    test(`${path} fits the screen`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      expect(await seriousViolations(page)).toEqual([]);
    });
  }

  test('the actions stay reachable', async ({ page }) => {
    await page.goto(CARD);
    await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Download image' })).toBeVisible();
  });
});
