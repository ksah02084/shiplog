import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { closeDb, openDb, test } from './support';

// The person profile on the seeded `demo/shiplog-demo` (docs/UI.md 4.5, ROADMAP Task 12). Ada is a
// typical profile with a narrative and a single-owner module; Barbara reviews far more than she
// merges; Dennis owns the orphaned module; the unlinked contributor has no login.

const REPO = '/r/demo/shiplog-demo';
const ADA = `${REPO}/people/ada-l`;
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

async function unlinkedId(): Promise<number> {
  const [row] = await db.$client<{ id: number }[]>`
    SELECT id::int AS id FROM people WHERE unlinked_key = 'demo-unlinked-key'`;
  if (!row) throw new Error('no unlinked person in the seed');
  return row.id;
}

/** The value of a fact (`dt` label) inside one impact card. */
async function fact(page: Page, card: string, label: string): Promise<string> {
  const section = page.getByRole('region', { name: card });
  const text = await section
    .locator('dl > div')
    .filter({ has: page.locator('dt', { hasText: label }) })
    .locator('dd')
    .first()
    .textContent();
  return (text ?? '').trim();
}

test.describe('overview', () => {
  test('header, the six impact cards, key figures, activity and clusters render from the seed', async ({
    page,
  }) => {
    await page.goto(ADA);
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    await expect(page.getByRole('link', { name: /@ada-l/ })).toHaveAttribute(
      'href',
      'https://github.com/ada-l',
    );
    await expect(page.getByText('Data as of Mar 2, 2026')).toBeVisible();
    // A linked user has a proof card.
    await expect(page.getByRole('link', { name: 'Proof card' })).toHaveAttribute(
      'href',
      '/u/ada-l/r/demo/shiplog-demo',
    );
    for (const card of [
      'Footprint',
      'Knowledge concentration',
      'Delivery',
      'Collaboration',
      'Durability',
      'Sustainability',
    ]) {
      await expect(page.getByRole('region', { name: card })).toBeVisible();
    }
    await expect(page.getByRole('heading', { level: 3, name: 'Commits' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'What they built' })).toBeVisible();
    // Every number has a drawer.
    await page.getByRole('button', { name: 'How is Share of current code computed' }).click();
    const drawer = page.getByRole('dialog', { name: 'Share of current code' });
    await expect(drawer.getByRole('link', { name: 'Read the full definition' })).toHaveAttribute(
      'href',
      '/methodology#footprint',
    );
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  });

  test('knowledge concentration is a risk with a warning icon and label, listed by path', async ({
    page,
  }) => {
    await page.goto(ADA);
    const card = page.getByRole('region', { name: 'Knowledge concentration' });
    await expect(
      card.getByText('Knowledge risk for the project, not a performance measure.'),
    ).toBeVisible();
    await expect(card.getByText('Single owner')).toBeVisible();
    await expect(card.locator('a[href*="/areas/apps/web"]')).toBeVisible();
    // Dennis owns the orphaned module.
    await page.goto(`${REPO}/people/dennis-r`);
    await expect(
      page.getByRole('region', { name: 'Knowledge concentration' }).getByText('Orphaned'),
    ).toBeVisible();
  });

  test('the narrative is labeled and cites PRs; it is absent for someone without one', async ({
    page,
  }) => {
    await page.goto(ADA);
    const summary = page.getByRole('region', { name: 'Summary' });
    await expect(summary.getByText('Auto-generated from PR history')).toBeVisible();
    await expect(summary.locator('a[href^="/r/demo/shiplog-demo/prs/"]').first()).toBeVisible();
    await summary.getByRole('button', { name: 'How is this generated' }).click();
    await expect(page.getByRole('dialog', { name: 'How is this generated' })).toContainText(
      'seed-smart',
    );
    await page.keyboard.press('Escape');
    await page.goto(`${REPO}/people/margaret-h`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Margaret');
    await expect(page.getByText('Auto-generated from PR history')).toBeHidden();
  });

  test('a reviewer-first profile lists collaboration first; others keep the fixed order', async ({
    page,
  }) => {
    const order = async (path: string) => {
      await page.goto(path);
      return page.locator('#impact-heading ~ ul > li h3').allTextContents();
    };
    expect((await order(`${REPO}/people/barbara-l`))[0]).toBe('Collaboration');
    expect((await order(ADA))[0]).toBe('Footprint');
  });

  test('the activity measure is a URL and the chart has a working table view', async ({ page }) => {
    await page.goto(ADA);
    const nav = page.getByRole('navigation', { name: 'Activity measure' });
    await nav.getByRole('link', { name: 'Commits' }).click();
    await expect(page).toHaveURL(/\?metric=commits$/);
    await expect(page.getByRole('heading', { name: /Commits per week/ })).toBeVisible();
    await page.getByRole('button', { name: 'Table' }).click();
    await expect(page.getByRole('columnheader', { name: 'Week of' })).toBeVisible();
    await page.getByRole('button', { name: 'Chart' }).click();
    await expect(page.locator('div[role="img"] svg').first()).toBeVisible();
    // The chart is reachable and readable from the keyboard.
    const chart = page.locator('div[role="img"]').first();
    await chart.focus();
    await page.keyboard.press('ArrowRight');
    await expect(chart).toBeFocused();
  });

  test('snapshot cards say "As of HEAD" with and without a range', async ({ page }) => {
    for (const path of [ADA, `${ADA}?range=90d`]) {
      await page.goto(path);
      await expect(
        page.getByRole('region', { name: 'Footprint' }).getByText('As of HEAD').first(),
      ).toBeVisible();
      await expect(
        page.getByRole('region', { name: 'Knowledge concentration' }).getByText('As of HEAD'),
      ).toBeVisible();
    }
  });

  test('works most with: two columns of people, with counts per PR, range-keeping links and a reviews link', async ({
    page,
  }) => {
    await page.goto(`${ADA}?range=12m`);
    const panel = page.getByRole('region', { name: 'Works most with' });
    await expect(panel.getByRole('heading', { name: 'They review' })).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Reviewed by' })).toBeVisible();
    const first = panel.locator('ul').first().locator('li').first();
    await expect(first).toContainText(/\d+ PRs? · \d+ substantive/);
    // Every partner is a link to their profile that keeps the range.
    const links = panel.locator('li a[href*="/people/"]');
    expect(await links.count()).toBeGreaterThan(0);
    for (const href of await links.evaluateAll((nodes) =>
      nodes.map((n) => n.getAttribute('href')),
    )) {
      expect(href).toMatch(/\/people\/[^?]+\?range=12m$/);
    }
    await expect(panel.getByRole('link', { name: 'All reviews' })).toHaveAttribute(
      'href',
      `${ADA}?range=12m&tab=reviews`,
    );
    await panel.getByRole('button', { name: 'How is this computed' }).click();
    await expect(page.getByRole('dialog', { name: 'Review partners' })).toBeVisible();
    await page.keyboard.press('Escape');
    // The panel sits between the impact cards and the activity chart.
    const order = await page
      .locator('h2')
      .evaluateAll((nodes) => nodes.map((n) => n.textContent?.trim()));
    const at = (title: string) => order.findIndex((text) => text?.startsWith(title));
    expect(at('Impact')).toBeLessThan(at('Works most with'));
    expect(at('Works most with')).toBeLessThan(at('Activity'));
  });

  test('works most with: an empty column and an empty panel say so; bots and unlinked people have none', async ({
    page,
  }) => {
    // Frances reviews others but nobody reviewed her PRs.
    await page.goto(`${REPO}/people/frances-a`);
    const panel = page.getByRole('region', { name: 'Works most with' });
    await expect(panel.getByText('Nobody reviewed their PRs in this range.')).toBeVisible();
    await expect(panel.getByText("No reviews of other people's PRs in this range.")).toBeHidden();
    await page.goto(`${ADA}?range=2024-01..2024-02`);
    await expect(
      page.getByRole('region', { name: 'Works most with' }).getByText(/No review activity/),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'They review' })).toHaveCount(0);
    await page.goto(`${REPO}/people/dependabot%5Bbot%5D`);
    await expect(page.getByRole('region', { name: 'Works most with' })).toHaveCount(0);
    await page.goto(`${REPO}/people/~${await unlinkedId()}`);
    await expect(page.getByRole('region', { name: 'Works most with' })).toHaveCount(0);
  });

  test('a sampled run says so on the cards that rest on ownership', async ({ page }) => {
    await page.goto(ADA);
    await expect(
      page.getByRole('region', { name: 'Footprint' }).getByText('Estimated from 64% of lines'),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Knowledge concentration' }).getByText('Estimated from 64%'),
    ).toBeVisible();
    await expect(page.getByText('2 notes about this analysis')).toBeVisible();
  });
});

test.describe('date range', () => {
  test('changes the additive numbers and marks snapshots and all-time figures', async ({
    page,
  }) => {
    await page.goto(ADA);
    const all = Number((await fact(page, 'Delivery', 'PRs merged')).replaceAll(',', ''));
    const allShare = await fact(page, 'Footprint', 'Share of current code');
    await page
      .getByRole('navigation', { name: 'Date range' })
      .getByRole('link', { name: '90 days' })
      .click();
    await expect(page).toHaveURL(/\?range=90d$/);
    const ranged = Number((await fact(page, 'Delivery', 'PRs merged')).replaceAll(',', ''));
    expect(ranged).toBeLessThan(all);
    // Snapshots keep their value and say "As of HEAD"; all-time context says so too.
    expect(await fact(page, 'Footprint', 'Share of current code')).toContain(
      allShare.split(' ')[0],
    );
    await expect(
      page.getByRole('region', { name: 'Footprint' }).getByText('As of HEAD').first(),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Knowledge concentration' }).getByText('As of HEAD'),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Durability' }).getByText('All time').first(),
    ).toBeVisible();
    // The range is kept on the person's links and survives a reload.
    await page.reload();
    await expect(page).toHaveURL(/\?range=90d$/);
    await expect(
      page.getByRole('region', { name: 'Footprint' }).locator('a[href*="/areas/"]').first(),
    ).toHaveAttribute('href', /range=90d/);
  });
});

test.describe('tabs', () => {
  test('each tab is a URL that survives reload, and sorts are deep links', async ({ page }) => {
    await page.goto(ADA);
    const tabs = page.getByRole('navigation', { name: 'Profile sections' });
    await tabs.getByRole('link', { name: 'Pull requests' }).click();
    await expect(page).toHaveURL(/\?tab=prs$/);
    const rows = page.locator('table tbody tr');
    await expect(rows.first()).toBeVisible();
    const firstNumber = await rows.first().locator('th a').textContent();
    // Sort by PR number: the natural direction is newest (highest) first.
    await page.getByRole('columnheader', { name: /^PR/ }).getByRole('link').click();
    await expect(page).toHaveURL(/\?tab=prs&sort=number$/);
    await page.getByRole('columnheader', { name: /^PR/ }).getByRole('link').click();
    await expect(page).toHaveURL(/\?tab=prs&sort=number&dir=asc$/);
    await page.reload();
    await expect(page).toHaveURL(/\?tab=prs&sort=number&dir=asc$/);
    const sorted = await page.locator('table tbody tr th a').allTextContents();
    const numbers = sorted.map((text) => Number(text.replace('#', '')));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(firstNumber).toMatch(/^#\d+$/);
    // Rows link to PR pages and areas, with a role per row.
    await expect(page.locator('a[href^="/r/demo/shiplog-demo/prs/"]').first()).toBeVisible();
    await expect(page.getByRole('cell', { name: /Author|Co-author/ }).first()).toBeVisible();
  });

  test('the reviews tab lists PRs reviewed with substantive and approval markers', async ({
    page,
  }) => {
    await page.goto(`${REPO}/people/barbara-l?tab=reviews`);
    const table = page.locator('table');
    await expect(table.getByText('Substantive').first()).toBeVisible();
    await expect(table.getByText('Approval only').first()).toBeVisible();
    await expect(table.locator('a[href*="/people/"]').first()).toBeVisible();
    await page
      .getByRole('columnheader', { name: /Author/ })
      .getByRole('link')
      .click();
    await expect(page).toHaveURL(/\?tab=reviews&sort=author$/);
    // The sorted page renders (a failing query would show the error screen instead).
    await expect(page.locator('table tbody tr').first()).toBeVisible();
  });

  test('the areas tab has a treemap with a table alternative and an areas table', async ({
    page,
  }) => {
    await page.goto(`${REPO}/people/ada-l?tab=areas`);
    await expect(page.locator('div[role="img"] svg').first()).toBeVisible();
    await page.getByRole('button', { name: 'Table' }).click();
    await expect(page.getByRole('columnheader', { name: 'Their share' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: /Surviving lines/ })).toBeVisible();
    await expect(page.locator('a[href*="/areas/apps/web"]').first()).toBeVisible();
    await page.goto(`${REPO}/people/ada-l?tab=areas&range=90d`);
    await expect(page.getByText('Surviving lines and shares are a snapshot')).toBeVisible();
  });

  test('the treemap shades by share with a legend, the footer count matches the tiles, and snapshots are always badged', async ({
    page,
  }) => {
    for (const path of [
      `${REPO}/people/ada-l?tab=areas`,
      `${REPO}/people/ada-l?tab=areas&range=90d`,
    ]) {
      await page.goto(path);
      const card = page.locator('section', {
        has: page.getByRole('heading', { name: 'Modules', exact: true }),
      });
      // The snapshot badge is there with and without a range.
      await expect(card.getByText('As of HEAD', { exact: true }).first()).toBeVisible();
      const legend = card.getByRole('list', { name: /Share of each module/ });
      for (const step of ['None', 'Under 15%', '15% to 50%', 'Over 50%']) {
        await expect(legend.getByText(step)).toBeVisible();
      }
      // The footer says how many of the drawn modules the person holds any of; the table of the
      // same modules agrees.
      await card.getByRole('button', { name: 'Table' }).click();
      const rows = card.locator('tbody tr');
      const drawn = await rows.count();
      let held = 0;
      for (let row = 0; row < drawn; row += 1) {
        const share = (await rows.nth(row).locator('td').nth(1).textContent()) ?? '';
        if (share.trim() !== '—') held += 1;
      }
      await expect(
        card.getByText(`holds part of ${held} of the ${drawn} modules drawn`),
      ).toBeVisible();
    }
  });

  test('a tile says the share in text, in the chart and its table', async ({ page }) => {
    await page.goto(`${REPO}/people/ada-l?tab=areas`);
    await expect(page.locator('div[role="img"] svg').first()).toContainText('theirs');
  });

  test('the pull requests tab labels summaries as auto-generated', async ({ page }) => {
    await page.goto(`${ADA}?tab=prs`);
    await expect(page.getByText('Auto-generated from PR history').first()).toBeVisible();
  });

  test('a feature cluster named by the model is labeled', async ({ page }) => {
    await page.goto(ADA);
    const built = page.getByRole('region', { name: 'What they built' });
    await expect(built.getByText('Auto-generated', { exact: true }).first()).toBeVisible();
    // The rule-named bucket is not.
    await expect(built.getByText('Other work in apps/web')).toBeVisible();
  });

  test('a range on a table tab is kept when changing tabs', async ({ page }) => {
    await page.goto(`${ADA}?range=6m&tab=prs`);
    await page
      .getByRole('navigation', { name: 'Profile sections' })
      .getByRole('link', { name: 'Reviews' })
      .click();
    await expect(page).toHaveURL(/\?range=6m&tab=reviews$/);
  });
});

test.describe('addresses', () => {
  test('an unknown or malformed person is a real 404', async ({ page }) => {
    for (const slug of ['nobody-here', '~999999999', 'a%20b', '~abc']) {
      const response = await page.goto(`${REPO}/people/${slug}`);
      expect(response?.status(), slug).toBe(404);
    }
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  });

  test('an unlinked person is reachable at ~id and labeled', async ({ page }) => {
    const id = await unlinkedId();
    const response = await page.goto(`${REPO}/people/~${id}`);
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Unlinked Contributor' }),
    ).toBeVisible();
    await expect(page.getByText('Unlinked', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/No GitHub account matched/).first()).toBeVisible();
    // The people table links to the same address.
    await page.goto(`${REPO}/people`);
    await expect(page.locator(`a[href="${REPO}/people/~${id}"]`).first()).toBeVisible();
  });

  test('a ~id for someone with a login and another casing redirect with a real 308', async ({
    page,
    request,
  }) => {
    await page.goto(ADA);
    const [ada] = await db.$client<
      { id: number }[]
    >`SELECT id::int AS id FROM people WHERE login = 'ada-l'`;
    const byId = await request.get(`${REPO}/people/~${ada?.id}?tab=prs`, { maxRedirects: 0 });
    expect(byId.status()).toBe(308);
    expect(byId.headers().location).toContain('/people/ada-l?tab=prs');
    const cased = await request.get(`${REPO}/people/ADA-L`, { maxRedirects: 0 });
    expect(cased.status()).toBe(308);
    expect(cased.headers().location).toContain('/people/ada-l');
  });

  test('the ~id of a person who was merged into a GitHub account redirects with a real 308 to them', async ({
    page,
    request,
  }) => {
    const [ada] = await db.$client<
      { id: number }[]
    >`SELECT id::int AS id FROM people WHERE login = 'ada-l'`;
    // The identity upgrade (ROADMAP Task 16): an unlinked identity found to be Ada, and one that
    // was merged into that one before (a chain).
    const [first] = await db.$client<{ id: number }[]>`
      INSERT INTO people (kind, display_name, unlinked_key, merged_into_person_id)
      VALUES ('unlinked', 'Ada Before', 'e2e-merged-first', ${ada?.id ?? 0}) RETURNING id::int AS id`;
    const [second] = await db.$client<{ id: number }[]>`
      INSERT INTO people (kind, display_name, unlinked_key, merged_into_person_id)
      VALUES ('unlinked', 'Ada Earlier', 'e2e-merged-second', ${first?.id ?? 0}) RETURNING id::int AS id`;
    try {
      for (const merged of [first, second]) {
        const response = await request.get(`${REPO}/people/~${merged?.id}?tab=prs`, {
          maxRedirects: 0,
        });
        expect(response.status()).toBe(308);
        expect(response.headers().location).toContain('/people/ada-l?tab=prs');
      }
      await page.goto(`${REPO}/people/~${second?.id}`);
      await expect(page).toHaveURL(ADA);
      await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();

      // Their cross-repository profile follows the same way.
      const profile = await request.get(`/u/~${second?.id}?range=6m`, { maxRedirects: 0 });
      expect(profile.status()).toBe(308);
      expect(profile.headers().location).toBe('/u/ada-l?range=6m');
    } finally {
      await db.$client`DELETE FROM people WHERE id IN (${second?.id ?? 0}, ${first?.id ?? 0})`;
    }
  });

  test('a merged person that kept a login and activity is neither searched nor given a profile', async ({
    page,
    request,
  }) => {
    const [ada] = await db.$client<
      { id: number }[]
    >`SELECT id::int AS id FROM people WHERE login = 'ada-l'`;
    const [merged] = await db.$client<{ id: number }[]>`
      INSERT INTO people (kind, github_user_id, login, display_name, merged_into_person_id)
      VALUES ('user', 990001, 'ada-ancient', 'Ada Ancient', ${ada?.id ?? 0}) RETURNING id::int AS id`;
    // The same activity as Ada in the live run, so only the merge keeps this row out of search.
    await db.$client`
      INSERT INTO run_person_stats
      SELECT (jsonb_populate_record(NULL::run_person_stats,
              to_jsonb(s) || jsonb_build_object('person_id', ${merged?.id ?? 0}::int))).*
      FROM run_person_stats s
      JOIN repos r ON r.current_run_id = s.run_id
      WHERE s.person_id = ${ada?.id ?? 0} AND r.owner = 'demo' AND r.name = 'shiplog-demo'`;
    try {
      await page.goto('/');
      await page.locator('header button[data-ready="true"]').first().waitFor();
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox').fill('ada');
      await expect(page.getByRole('option', { name: /Ada Lovelace/ })).toBeVisible();
      await expect(page.getByRole('option', { name: /Ada Ancient/ })).toHaveCount(0);
      expect((await request.get('/u/ada-ancient', { maxRedirects: 0 })).status()).toBe(404);
    } finally {
      await db.$client`DELETE FROM run_person_stats WHERE person_id = ${merged?.id ?? 0}`;
      await db.$client`DELETE FROM people WHERE id = ${merged?.id ?? 0}`;
    }
  });

  test('a person of a repository that was never analyzed offers to analyze it', async ({
    page,
  }) => {
    await page.goto('/r/nobody/never-analyzed/people/ada-l');
    await expect(page.getByRole('button', { name: /Analyze/ })).toBeVisible();
  });

  test('a bot is reachable and labeled', async ({ page }) => {
    const response = await page.goto(`${REPO}/people/dependabot%5Bbot%5D`);
    expect(response?.status()).toBe(200);
    await expect(page.getByText('Bot', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/automated account/i)).toBeVisible();
  });

  test('a renamed repository answers the old address with a 308 to the canonical one', async ({
    request,
  }) => {
    const response = await request.get('/r/demo/shiplog-demo-legacy/people/ada-l?tab=prs', {
      maxRedirects: 0,
    });
    expect(response.status()).toBe(308);
    expect(response.headers().location).toContain('/r/demo/shiplog-demo/people/ada-l?tab=prs');
  });

  test('redundant and invalid parameters are redirected to the canonical URL', async ({
    request,
  }) => {
    for (const [path, expected] of [
      ['?tab=overview&range=all&metric=prs', ''],
      ['?tab=prs&metric=commits', '?tab=prs'],
      ['?tab=bogus', ''],
      ['?tab=prs&sort=merged&dir=desc', '?tab=prs'],
      ['?sort=lines', ''],
    ] as const) {
      const response = await request.get(`${ADA}${path}`, { maxRedirects: 0 });
      expect(response.status(), path).toBe(308);
      expect(new URL(response.headers().location ?? '', 'http://x').search, path).toBe(expected);
    }
    expect((await request.get(`${ADA}?tab=prs&range=6m`, { maxRedirects: 0 })).status()).toBe(200);
  });

  test('every link on the page is canonical: following it never redirects', async ({
    page,
    request,
  }) => {
    for (const path of [ADA, `${ADA}?tab=prs`, `${ADA}?tab=areas&range=6m`]) {
      await page.goto(path);
      const hrefs = await page
        .locator('main a[href^="/r/demo/shiplog-demo/people"]')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
      for (const href of new Set(hrefs)) {
        const response = await request.get(href, { maxRedirects: 0 });
        expect(response.status(), href).toBe(200);
      }
    }
  });
});

test.describe('safety and content', () => {
  test('PR titles are text, never markup', async ({ page }) => {
    const [pr] = await db.$client<
      { title: string }[]
    >`SELECT title FROM pull_requests WHERE number = 1`;
    const evil = '<img src=x onerror="window.__pwned=1"> & <b>bold</b>';
    await db.$client`UPDATE pull_requests SET title = ${evil} WHERE number = 1`;
    try {
      await page.goto(`${REPO}/people/ada-l?tab=prs&sort=number&dir=asc`);
      await expect(page.getByText(evil).first()).toBeVisible();
      expect(await page.locator('main img[src="x"]').count()).toBe(0);
      expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();
    } finally {
      await db.$client`UPDATE pull_requests SET title = ${pr?.title ?? ''} WHERE number = 1`;
    }
  });

  test('makes no requests outside the app and the avatar host', async ({ page }) => {
    const hosts = new Set<string>();
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.protocol.startsWith('http')) hosts.add(url.host);
    });
    await page.goto(ADA);
    await page.waitForLoadState('networkidle');
    expect([...hosts].filter((host) => !host.startsWith('localhost'))).toEqual([]);
  });
});

test.describe('accessibility', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test.describe(scheme, () => {
      test.use({ colorScheme: scheme });

      for (const [label, path] of [
        ['overview', ADA],
        ['overview with a range and the commits measure', `${ADA}?range=90d&metric=commits`],
        ['reviewer-first overview', `${REPO}/people/barbara-l`],
        ['pull requests tab', `${ADA}?tab=prs`],
        ['reviews tab', `${ADA}?tab=reviews`],
        ['areas tab', `${ADA}?tab=areas`],
        ['areas tab with a range', `${ADA}?tab=areas&range=90d`],
      ] as const) {
        test(`${label} has no serious violations`, async ({ page }) => {
          await page.goto(path);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          if (label.startsWith('overview')) {
            await expect(page.locator('div[role="img"] svg').first()).toBeVisible();
          }
          expect(await seriousViolations(page)).toEqual([]);
        });
      }

      test('overview with the table view and an open drawer has none', async ({ page }) => {
        await page.goto(ADA);
        await page.getByRole('button', { name: 'Table' }).click();
        await page.getByRole('button', { name: 'How is Survival rate computed' }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });
    });
  }

  test('the keyboard reaches the tabs, the facts drawers and the sort headers', async ({
    page,
  }) => {
    await page.goto(ADA);
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    const reached = new Set<string>();
    for (let presses = 0; presses < 60; presses += 1) {
      await page.keyboard.press('Tab');
      reached.add(
        await page.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 40) ?? ''),
      );
    }
    for (const wanted of ['Copy link', 'Overview', 'Pull requests', 'Areas']) {
      expect(
        [...reached].some((label) => label.includes(wanted)),
        wanted,
      ).toBe(true);
    }
    // A drawer opens and closes from the keyboard.
    const trigger = page.getByRole('button', { name: 'How is Tenure computed' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Tenure' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    // A tab opens from the keyboard.
    await page
      .getByRole('navigation', { name: 'Profile sections' })
      .getByRole('link', { name: 'Reviews' })
      .focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\?tab=reviews$/);
    await expect(page.getByRole('link', { name: 'Reviews' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  for (const [label, path] of [
    ['overview', ADA],
    ['reviewer-first overview', `${REPO}/people/barbara-l`],
    ['pull requests tab', `${ADA}?tab=prs`],
    ['reviews tab', `${ADA}?tab=reviews`],
    ['areas tab', `${ADA}?tab=areas`],
  ] as const) {
    test(`${label} fits the screen`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      expect(await seriousViolations(page)).toEqual([]);
    });
  }

  test('works most with stacks its columns', async ({ page }) => {
    await page.goto(ADA);
    const panel = page.getByRole('region', { name: 'Works most with' });
    const left = await panel.getByRole('heading', { name: 'They review' }).boundingBox();
    const right = await panel.getByRole('heading', { name: 'Reviewed by' }).boundingBox();
    expect(left && right && right.y > left.y + 20).toBe(true);
    expect(left && right && Math.abs(right.x - left.x) < 2).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  });

  test('the activity card controls fit on one row with the measure in a menu', async ({ page }) => {
    await page.goto(ADA);
    const card = page.getByRole('region', { name: 'Activity' });
    await expect(card.getByRole('button', { name: 'Chart' })).toBeVisible();
    await card.locator('summary').click();
    await card.getByRole('link', { name: 'Commits' }).click();
    await expect(page).toHaveURL(/\?metric=commits$/);
  });

  test('wide tables scroll inside their own region', async ({ page }) => {
    await page.goto(`${ADA}?tab=prs`);
    const region = page.locator('[data-scroll-region]').first();
    await expect(region.getByRole('table')).toBeVisible();
    expect(await region.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  });
});

test.describe('the Proof card button', () => {
  test('opens the proof card of a linked user', async ({ page }) => {
    await page.goto(ADA);
    await page.getByRole('link', { name: 'Proof card' }).click();
    await expect(page).toHaveURL('/u/ada-l/r/demo/shiplog-demo');
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
  });

  test('is absent for a bot and for an unlinked identity, who have no /u/ page', async ({
    page,
  }) => {
    await page.goto(`${REPO}/people/dependabot%5Bbot%5D`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Proof card' })).toHaveCount(0);
    await page.goto(`${REPO}/people/~${await unlinkedId()}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Proof card' })).toHaveCount(0);
  });
});
