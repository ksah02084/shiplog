import { expect } from '@playwright/test';
import { test } from './support';

const DARK_BG = 'rgb(9, 9, 11)';
const LIGHT_BG = 'rgb(250, 250, 250)';

test.describe('theme', () => {
  test('follows the system preference when nothing is chosen', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
    await expect(page.locator('html')).toHaveCSS('background-color', DARK_BG);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveCSS('background-color', LIGHT_BG);
  });

  test('the toggle persists across reloads and wins over the system preference', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('html')).toHaveCSS('background-color', DARK_BG);

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.goto('/methodology');
    await expect(page.locator('html')).toHaveCSS('background-color', DARK_BG);
  });

  test('the chosen theme is in the server-rendered HTML, so a reload has no flash', async ({
    browser,
    baseURL,
  }) => {
    // JavaScript off: whatever is painted comes from the server response alone.
    const context = await browser.newContext({
      javaScriptEnabled: false,
      colorScheme: 'light',
      baseURL,
    });
    await context.addCookies([{ name: 'theme', value: 'dark', url: baseURL ?? '' }]);
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('html')).toHaveCSS('background-color', DARK_BG);
    await expect(page.locator('body')).toHaveCSS('color', 'rgb(250, 250, 250)');
    await context.close();
  });
});
