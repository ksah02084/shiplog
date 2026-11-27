import AxeBuilder from '@axe-core/playwright';
import { test as base, type Page } from '@playwright/test';
import { closeDb, createDb, type Db } from '@shiplog/db';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://shiplog:shiplog@localhost:5432/shiplog_test';

/** A connection for driving run state, the way the worker would. Close it in `afterAll`. */
export function openDb(): Db {
  return createDb(TEST_DATABASE_URL, { max: 1 });
}

export { closeDb };

/** A repository name no other test uses, so tests do not see each other's runs. */
export function uniqueRepo(label: string): { owner: string; name: string } {
  return { owner: 'e2e', name: `${label}-${Date.now().toString(36)}` };
}

export function runIdFrom(url: string): string {
  const id = new URL(url).searchParams.get('run');
  if (!id) throw new Error(`no run id in ${url}`);
  return id;
}

/** Submits the landing form for `owner/name` and waits for the progress page. Returns the run id. */
export async function requestRun(page: Page, owner: string, name: string): Promise<string> {
  await page.goto('/');
  await page.getByLabel('GitHub repository').fill(`${owner}/${name}`);
  await page.getByRole('button', { name: 'Analyze' }).click();
  await page.waitForURL(new RegExp(`/r/${owner}/${name}/analyzing\\?run=`));
  return runIdFrom(page.url());
}

/** Serious and critical WCAG 2.2 AA violations on the page (or inside `within`), as ids and the nodes they hit. */
export async function seriousViolations(page: Page, within?: string) {
  const builder = new AxeBuilder({ page }).withTags([
    'wcag2a',
    'wcag2aa',
    'wcag21a',
    'wcag21aa',
    'wcag22aa',
  ]);
  // An open dialog dims the page behind it; scope the scan to the dialog then.
  const results = await (within ? builder.include(within) : builder).analyze();
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target),
    }));
}

/**
 * Waits until the page's client components are wired up: the header's Search button sets
 * `data-ready` when it mounts, and everything on a page hydrates in the same pass. Clicking a
 * drawer, menu or toggle before that does nothing, which made such tests flaky.
 */
export async function waitForHydration(page: Page): Promise<void> {
  await page.locator('header button[data-ready="true"]').first().waitFor();
}

/**
 * The Playwright `test` with one change: after `page.goto` loads an HTML page, it waits for
 * hydration. Specs that click anything import this instead of the plain one.
 */
export const test = base.extend({
  page: async ({ page, javaScriptEnabled }, use) => {
    const goto = page.goto.bind(page);
    page.goto = async (...args: Parameters<Page['goto']>) => {
      const response = await goto(...args);
      const html = (response?.headers()['content-type'] ?? '').includes('text/html');
      // Without JavaScript (a few tests turn it off) nothing hydrates: there is nothing to wait for.
      if (javaScriptEnabled && response?.ok() && html) await waitForHydration(page);
      return response;
    };
    await use(page);
  },
});
