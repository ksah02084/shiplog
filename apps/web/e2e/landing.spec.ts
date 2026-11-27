import { expect } from '@playwright/test';
import { requestRun, runIdFrom, test, uniqueRepo } from './support';

test.describe('landing page', () => {
  test('lists the recently analyzed demo repository', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const row = page.getByRole('row', { name: /demo\/shiplog-demo/ });
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: 'demo/shiplog-demo' }).click();
    await expect(page).toHaveURL('/r/demo/shiplog-demo');
  });

  test('an invalid URL shows the inline error and does not navigate', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('GitHub repository').fill('https://gitlab.com/acme/widget');
    await page.getByRole('button', { name: 'Analyze' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'GitHub repository' })).toHaveText(
      'That does not look like a GitHub repository. Use owner/repo or a github.com URL.',
    );
    await expect(page).toHaveURL('/');
    // The input keeps what was typed and is marked invalid.
    const input = page.getByLabel('GitHub repository');
    await expect(input).toHaveValue('https://gitlab.com/acme/widget');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  test('the whole submit path works from the keyboard', async ({ page }) => {
    const { owner, name } = uniqueRepo('keyboard');
    await page.goto('/');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    const input = page.getByLabel('GitHub repository');
    for (let presses = 0; presses < 8; presses += 1) {
      if (await input.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(input).toBeFocused();
    await page.keyboard.type(`https://github.com/${owner}/${name}`);
    await page.keyboard.press('Enter');
    await page.waitForURL(new RegExp(`/r/${owner}/${name}/analyzing\\?run=`));
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`${owner}/${name}`);
  });

  test('a valid URL creates a run; resubmitting while it is active returns the same run', async ({
    page,
  }) => {
    const { owner, name } = uniqueRepo('resubmit');
    const first = await requestRun(page, owner, name);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(await requestRun(page, owner, name)).toBe(first);

    await page.goto('/');
    await page
      .getByLabel('GitHub repository')
      .fill(`github.com/${owner.toUpperCase()}/${name}/pulls`);
    await page.getByRole('button', { name: 'Analyze' }).click();
    await page.waitForURL(/analyzing\?run=/);
    expect(runIdFrom(page.url())).toBe(first);
  });
});
