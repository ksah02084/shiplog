import { expect, test } from '@playwright/test';

const PAGES = [
  '/',
  '/methodology',
  '/r/demo/shiplog-demo',
  '/r/nobody/never-analyzed',
  '/r/-bad/x',
];

test.describe('status route', () => {
  test('an unknown run is a 404 JSON response without internals', async ({ request }) => {
    const response = await request.get('/api/runs/01900000-0000-7000-8000-0000000000ff');
    expect(response.status()).toBe(404);
    expect(response.headers()['content-type']).toContain('application/json');
    expect(await response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Run not found.' },
    });
  });

  test('a known run returns the status JSON', async ({ request }) => {
    const response = await request.get('/api/runs/01900000-0000-7000-8000-000000000002');
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      status: 'ready',
      redirectTo: '/r/demo/shiplog-demo',
      error: null,
    });
    expect(body.stages).toHaveLength(7);
  });
});

const API = '/api/runs/01900000-0000-7000-8000-000000000002';

function directive(csp: string, name: string): string {
  return csp.split('; ').find((part) => part.startsWith(`${name} `)) ?? '';
}

test.describe('security headers', () => {
  for (const path of [...PAGES, API]) {
    test(`${path} carries the CSP and hardening headers`, async ({ request }) => {
      const headers = (await request.get(path)).headers();
      const csp = headers['content-security-policy'] ?? '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).not.toContain('unsafe-eval');
      expect(directive(csp, 'script-src')).toMatch(
        /^script-src 'nonce-[\w+/=-]+' 'strict-dynamic'$/,
      );
      expect(directive(csp, 'script-src')).not.toContain('unsafe-inline');
      expect(directive(csp, 'style-src-attr')).toBe("style-src-attr 'unsafe-inline'");
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(headers['x-frame-options']).toBe('DENY');
    });
  }

  test('every request gets its own nonce', async ({ request }) => {
    const nonceOf = async () => {
      const csp = (await request.get('/')).headers()['content-security-policy'] ?? '';
      return /'nonce-([^']+)'/.exec(csp)?.[1];
    };
    const [first, second] = [await nonceOf(), await nonceOf()];
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
  });

  test('Next.js stamps the nonce on its inline scripts', async ({ request }) => {
    const response = await request.get('/methodology');
    const nonce = /'nonce-([^']+)'/.exec(response.headers()['content-security-policy'] ?? '')?.[1];
    const html = await response.text();
    const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>/g)];
    expect(inline.length).toBeGreaterThan(0);
    for (const [, attributes] of inline) expect(attributes).toContain(`nonce="${nonce}"`);
  });

  test('an invalid repository address is a real 404', async ({ request }) => {
    expect((await request.get('/r/-bad/x')).status()).toBe(404);
  });
});

test.describe('the policy does not break the app', () => {
  for (const path of [
    '/',
    '/methodology',
    '/r/demo/shiplog-demo',
    '/r/demo/shiplog-demo/analyzing',
  ]) {
    test(`${path} runs without CSP violations`, async ({ page }) => {
      const problems: string[] = [];
      page.on('console', (message) => {
        if (/content security policy/i.test(message.text())) problems.push(message.text());
      });
      page.on('pageerror', (error) => problems.push(error.message));
      await page.goto(path);
      // Hydration, the theme menu and a form action all go through the nonced scripts.
      await page.getByRole('button', { name: 'Theme' }).click();
      await page.getByRole('menuitemradio', { name: 'Light' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      expect(problems).toEqual([]);
    });
  }
});
