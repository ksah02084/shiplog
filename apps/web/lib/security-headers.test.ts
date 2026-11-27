import { describe, expect, test } from 'vitest';
import { contentSecurityPolicy, staticSecurityHeaders } from './security-headers';

describe('content security policy', () => {
  const csp = contentSecurityPolicy('abc123', false);
  const directive = (name: string) =>
    csp
      .split('; ')
      .find((part) => part.startsWith(`${name} `))
      ?.slice(name.length + 1);

  test('scripts need the per-request nonce and nothing else', () => {
    expect(directive('script-src')).toBe("'nonce-abc123' 'strict-dynamic'");
  });

  test('is locked to self and GitHub avatars', () => {
    expect(directive('default-src')).toBe("'self'");
    expect(directive('img-src')).toContain('https://avatars.githubusercontent.com');
    expect(directive('object-src')).toBe("'none'");
    expect(directive('frame-ancestors')).toBe("'none'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('ws:');
  });

  test('styles use the nonce; only style attributes are inline', () => {
    expect(directive('style-src')).toBe("'self' 'nonce-abc123'");
    expect(directive('style-src-attr')).toBe("'unsafe-inline'");
  });

  test('different nonces give different policies', () => {
    expect(contentSecurityPolicy('one', false)).not.toBe(contentSecurityPolicy('two', false));
  });

  test('development adds only what hot reload needs', () => {
    const dev = contentSecurityPolicy('abc123', true);
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain('ws:');
    expect(dev).toContain("style-src 'self' 'unsafe-inline'");
  });
});

describe('static security headers', () => {
  test('sets the hardening headers', () => {
    const headers = Object.fromEntries(staticSecurityHeaders().map((h) => [h.key, h.value]));
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['X-Frame-Options']).toBe('DENY');
  });
});
