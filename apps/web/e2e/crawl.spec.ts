import { expect, test } from '@playwright/test';

// A crawl from the dashboard to depth 3 (ROADMAP Task 13): every internal link on every page it
// reaches answers 200 at once (a link never redirects) and none is broken. The crawl reads the
// links out of the served HTML, so it covers what a visitor can click without a browser per page.

const START = '/r/demo/shiplog-demo';
const MAX_DEPTH = 3;
/** A safety cap; the test fails if the crawl reaches it, so a truncated crawl cannot pass. */
const MAX_PAGES = 4000;

function internalLinks(html: string, from: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/<a\s[^>]*?href="([^"]*)"/g)) {
    const href = (match[1] ?? '').replaceAll('&amp;', '&');
    if (href === '' || href.startsWith('#') || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
    const url = new URL(href, `http://localhost${from}`);
    if (url.pathname.startsWith('/api/')) continue;
    found.add(`${url.pathname}${url.search}`);
  }
  return [...found];
}

test('every internal link reachable from the dashboard in three steps resolves', async ({
  request,
}) => {
  test.setTimeout(240_000);
  const seen = new Set<string>([START]);
  let frontier = [START];
  const problems: string[] = [];
  const byKind = new Map<string, number>();

  for (let depth = 0; depth <= MAX_DEPTH && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const path of frontier) {
      const response = await request.get(path, { maxRedirects: 0 });
      const status = response.status();
      if (status !== 200) {
        problems.push(`${status} ${path}`);
        continue;
      }
      const kind =
        path
          .replace(/\/r\/[^/]+\/[^/]+/, '')
          .split('?')[0]
          ?.split('/')
          .slice(0, 2)
          .join('/') || '/';
      byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
      if (depth === MAX_DEPTH || !(response.headers()['content-type'] ?? '').includes('text/html'))
        continue;
      for (const link of internalLinks(await response.text(), path)) {
        if (seen.has(link) || seen.size >= MAX_PAGES) continue;
        seen.add(link);
        next.push(link);
      }
    }
    frontier = next;
  }
  expect(problems).toEqual([]);
  // The crawl reached every page type the task adds, and the profile pages too.
  expect([...byKind.keys()].sort()).toEqual(
    expect.arrayContaining(['/areas', '/people', '/prs', '/']),
  );
  expect(seen.size).toBeGreaterThan(50);
  // The crawl ended because it ran out of links, not because it hit its cap.
  expect(seen.size).toBeLessThan(MAX_PAGES);
});
