import { expect } from '@playwright/test';
import { test } from './support';

test.describe('landing layout on a phone', () => {
  test.use({ viewport: { width: 400, height: 800 } });

  test('hides the contributors column and keeps names and dates on one line', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('columnheader', { name: 'Contributors' })).toBeHidden();
    const row = page.getByRole('row', { name: /demo\/shiplog-demo/ });
    await expect(row).toBeVisible();
    const link = await row.getByRole('link').boundingBox();
    const date = await row.getByRole('cell').last().boundingBox();
    // One line of 14px text is about 21px tall; a wrapped cell would be double that.
    expect(link?.height ?? 99).toBeLessThan(30);
    expect(date?.height ?? 99).toBeLessThan(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      400,
    );
  });
});

test('the landing table shows contributors on wide screens', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('columnheader', { name: 'Contributors' })).toBeVisible();
});

test('every page type starts at the same height', async ({ page }) => {
  const tops: number[] = [];
  for (const path of ['/', '/methodology', '/r/nobody/never-analyzed', '/r/-bad/x']) {
    await page.goto(path);
    const heading = page.getByRole('heading', { level: 1 }).first();
    await expect(heading).toBeVisible();
    tops.push(Math.round((await heading.boundingBox())?.y ?? -1));
  }
  expect(new Set(tops).size).toBe(1);
});

test.describe('methodology table of contents', () => {
  test('is a sticky "On this page" list built from the headings on wide screens', async ({
    page,
  }) => {
    await page.goto('/methodology');
    const toc = page.getByRole('navigation', { name: 'On this page' });
    await expect(toc).toBeVisible();
    await toc.getByRole('link', { name: /Knowledge concentration/ }).click();
    await expect(page).toHaveURL(/#knowledge$/);
    await page.mouse.wheel(0, 600);
    await expect(toc).toBeInViewport();
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 400, height: 800 } });
    test('is hidden', async ({ page }) => {
      await page.goto('/methodology');
      await expect(page.getByRole('navigation', { name: 'On this page' })).toBeHidden();
    });
  });
});

test.describe('server-side validation without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('a bad address is still rejected, by the server action', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('GitHub repository').fill('not a repo');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: 'GitHub repository' })).toHaveText(
      'That does not look like a GitHub repository. Use owner/repo or a github.com URL.',
    );
  });
});

test.describe('fonts', () => {
  test('Latin Extended letters are drawn with the self-hosted fonts, not a system fallback', async ({
    page,
  }) => {
    await page.goto('/');
    await page.evaluate(async () => {
      const sample = (id: string, family: string) => {
        const span = document.createElement('span');
        span.id = id;
        span.style.fontFamily = family;
        span.textContent = 'ł ř ő ș Łukasz Řehoř Őry Ștefan';
        document.body.append(span);
      };
      sample('sample-sans', 'var(--font-sans)');
      sample('sample-mono', 'var(--font-mono)');
      await document.fonts.ready;
    });
    const client = await page.context().newCDPSession(page);
    await client.send('DOM.enable');
    await client.send('CSS.enable');
    const { root } = await client.send('DOM.getDocument');

    for (const id of ['sample-sans', 'sample-mono']) {
      const { nodeId } = await client.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: `#${id}`,
      });
      // Fonts load lazily the first time a glyph needs them; poll until they are in use.
      await expect
        .poll(async () => {
          const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId });
          return fonts.filter((font) => !font.isCustomFont).map((font) => font.familyName);
        })
        .toEqual([]);
      const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId });
      expect(fonts.length).toBeGreaterThan(0);
    }
    await page.locator('#sample-sans').screenshot({ path: 'test-results/latin-ext-sample.png' });
  });
});
