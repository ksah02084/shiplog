import { expect, type Page } from '@playwright/test';
import { seriousViolations, test } from './support';

// The command menu (docs/UI.md 6, ROADMAP Task 13) on the seeded `demo/shiplog-demo`.

const REPO = '/r/demo/shiplog-demo';
const trigger = (page: Page) => page.getByRole('button', { name: 'Search' });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Search' });
const input = (page: Page) => dialog(page).getByRole('combobox', { name: 'Search' });

/** Loads the page and waits until the menu's shortcut and button are wired up. */
async function load(page: Page, path: string) {
  await page.goto(path);
  await expect(trigger(page)).toHaveAttribute('data-ready', 'true');
}

test.describe('opening and closing', () => {
  test('Ctrl+K opens it with the input focused and Escape closes it', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    await expect(dialog(page)).toBeVisible();
    await expect(input(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
  });

  test('Meta+K toggles it', async ({ page }) => {
    await load(page, '/');
    await page.keyboard.press('Meta+k');
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Meta+k');
    await expect(dialog(page)).toBeHidden();
  });

  test('the header button opens it and focus returns to the button on close', async ({ page }) => {
    await load(page, REPO);
    await trigger(page).focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(trigger(page)).toBeFocused();
  });

  test('focus stays inside the dialog while it is open', async ({ page }) => {
    await load(page, REPO);
    await trigger(page).click();
    await expect(input(page)).toBeFocused();
    for (let tab = 0; tab < 6; tab += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(
        true,
      );
    }
  });

  test('is a labelled combobox with a listbox, and axe is clean in both themes', async ({
    page,
  }) => {
    await load(page, REPO);
    await trigger(page).click();
    await input(page).fill('ada');
    await expect(dialog(page).getByRole('option', { name: /Ada Lovelace/ })).toBeVisible();
    await expect(dialog(page).getByRole('listbox')).toBeVisible();
    await expect(input(page)).toHaveAttribute('aria-controls', /.+/);
    await expect(input(page)).toHaveAttribute('aria-activedescendant', /.+/);
    expect(await seriousViolations(page, '[role="dialog"]')).toEqual([]);
    await page.emulateMedia({ colorScheme: 'dark' });
    expect(await seriousViolations(page, '[role="dialog"]')).toEqual([]);
  });
});

test.describe('searching inside a repository', () => {
  test('arrow keys and Enter open a person', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    await input(page).fill('lovelace');
    const first = dialog(page).getByRole('option').first();
    await expect(first).toContainText('Ada Lovelace');
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`${REPO}/people/ada-l`);
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
    await expect(dialog(page)).toBeHidden();
  });

  test('ArrowDown moves the selection and Enter opens that row', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    await input(page).fill('web');
    const options = dialog(page).getByRole('option');
    await expect(options.first()).toContainText('apps/web');
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(options.first()).toHaveAttribute('aria-selected', 'false');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`${REPO}/areas/apps/web/src`);
    await expect(page.getByRole('heading', { level: 1, name: 'apps/web/src' })).toBeVisible();
  });

  test('#12 jumps to the pull request', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    await input(page).fill('#12');
    await expect(dialog(page).getByRole('option').first()).toContainText('#12 ');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`${REPO}/prs/12`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('#12');
  });

  test('a number nothing has says so, and awkward area names are found', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    await input(page).fill('#99999');
    await expect(dialog(page).getByText('No pull request with that number.')).toBeVisible();
    await input(page).fill('100%');
    await expect(dialog(page).getByRole('option', { name: /docs\/100%/ })).toBeVisible();
    await expect(dialog(page).getByRole('option', { name: /docs\/100x/ })).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`${REPO}/areas/docs/100%25`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('docs/100%');
  });

  test('results are scoped to the repository the page is in', async ({ page }) => {
    await load(page, `${REPO}/people/ada-l`);
    await page.keyboard.press('Control+k');
    await expect(dialog(page).getByText('In demo/shiplog-demo')).toBeVisible();
    await input(page).fill('shiplog');
    await expect(dialog(page).getByText('No results.')).toBeVisible();
    await expect(dialog(page).getByText('Repositories', { exact: true })).toHaveCount(0);
  });

  test('a range on the page is kept on the links it opens', async ({ page }) => {
    await load(page, `${REPO}?range=6m`);
    await page.keyboard.press('Control+k');
    await input(page).fill('lovelace');
    await expect(dialog(page).getByRole('option', { name: /Ada Lovelace/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`${REPO}/people/ada-l?range=6m`);
  });

  test('one letter asks for more, and the query is size-limited', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    await input(page).fill('a');
    await expect(dialog(page).getByText('Type at least 2 characters.')).toBeVisible();
    await expect(input(page)).toHaveAttribute('maxlength', '100');
    await input(page).fill('x'.repeat(300));
    expect(await input(page).inputValue()).toHaveLength(100);
  });

  test('typed markup is shown as text, never run', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    const markup = '<img src=x onerror="window.__xss=1">';
    await input(page).fill(markup);
    await expect(dialog(page).getByText('No results.')).toBeVisible();
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    expect(await dialog(page).locator('img').count()).toBe(0);
  });
});

test.describe('searching everywhere', () => {
  test('on the landing page it finds repositories and people across repositories', async ({
    page,
  }) => {
    await load(page, '/');
    await page.keyboard.press('Control+k');
    await expect(dialog(page).getByText('Across public repositories')).toBeVisible();
    await input(page).fill('shiplog-demo');
    await expect(dialog(page).getByRole('option', { name: /demo\/shiplog-demo/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(REPO);

    await page.goto('/');
    await expect(trigger(page)).toHaveAttribute('data-ready', 'true');
    await page.keyboard.press('Control+k');
    await input(page).fill('grace');
    const person = dialog(page).getByRole('option', { name: /Grace Hopper/ });
    await expect(person).toContainText('@grace-h');
    await person.click();
    // Outside a repository a person opens their cross-repository profile.
    await expect(page).toHaveURL('/u/grace-h');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Grace Hopper');
  });
});

test.describe('actions', () => {
  test('Toggle theme flips the page theme and the theme menu follows', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    await input(page).fill('theme');
    await dialog(page).getByRole('option', { name: 'Toggle theme' }).click();
    await expect(dialog(page)).toBeHidden();
    const first = await page.locator('html').getAttribute('data-theme');
    expect(['light', 'dark']).toContain(first);
    await page.keyboard.press('Control+k');
    await input(page).fill('theme');
    await page.keyboard.press('Enter');
    const second = await page.locator('html').getAttribute('data-theme');
    expect(second).not.toBe(first);
  });

  test('Go to methodology navigates', async ({ page }) => {
    await load(page, REPO);
    await page.keyboard.press('Control+k');
    await input(page).fill('method');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/methodology');
  });

  test('Copy link copies the address of the page', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await load(page, `${REPO}?range=6m`);
    await page.keyboard.press('Control+k');
    await input(page).fill('copy');
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByText('Link copied.').first()).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  });

  test('inside a repository the dashboard and people shortcuts are offered', async ({ page }) => {
    await load(page, `${REPO}/areas/apps`);
    await page.keyboard.press('Control+k');
    await expect(dialog(page).getByRole('option', { name: 'Repository dashboard' })).toBeVisible();
    await dialog(page).getByRole('option', { name: 'All people' }).click();
    await expect(page).toHaveURL(`${REPO}/people`);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test('the header button is there, opens the menu, and the menu fits the screen', async ({
    page,
  }) => {
    await load(page, REPO);
    await expect(trigger(page)).toBeVisible();
    await trigger(page).click();
    await input(page).fill('lovelace');
    await expect(dialog(page).getByRole('option', { name: /Ada Lovelace/ })).toBeVisible();
    const box = await dialog(page).boundingBox();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
    expect(await seriousViolations(page, '[role="dialog"]')).toEqual([]);
    await dialog(page)
      .getByRole('option', { name: /Ada Lovelace/ })
      .click();
    await expect(page).toHaveURL(`${REPO}/people/ada-l`);
  });
});
