import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { requestRun, test, uniqueRepo } from './support';

async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map((node) => node.target),
    }));
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`axe (${scheme})`, () => {
    test.use({ colorScheme: scheme });

    test('landing page', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('invalid input state', async ({ page }) => {
      await page.goto('/');
      await page.getByLabel('GitHub repository').fill('nope');
      await page.getByRole('button', { name: 'Analyze' }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'GitHub repository' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('progress page', async ({ page }) => {
      const { owner, name } = uniqueRepo(`axe-${scheme}`);
      await requestRun(page, owner, name);
      await expect(page.getByRole('listitem')).toHaveCount(7);
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('methodology page', async ({ page }) => {
      await page.goto('/methodology');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('not found page', async ({ page }) => {
      await page.goto('/r/-bad/x');
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}
