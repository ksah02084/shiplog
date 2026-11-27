// Response headers (ARCHITECTURE 10). The static ones come from next.config.ts; the CSP carries a
// per-request nonce and is set by proxy.ts, so it lives apart and a test can read both.
//
// CSP: `default-src 'self'`, avatars from GitHub only. Scripts need the nonce, and
// `'strict-dynamic'` lets the nonced Next.js bootstrap load its chunks; nothing else may run.
// Styles come from our own stylesheet or a nonced element. Inline style *attributes* stay allowed
// (`style-src-attr`): ECharts and Radix position elements with them, and an attribute cannot
// execute script.

export interface Header {
  key: string;
  value: string;
}

/** `isDevelopment` loosens scripts and styles for React refresh and the HMR socket. */
export function contentSecurityPolicy(nonce: string, isDevelopment: boolean): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(isDevelopment ? ["'unsafe-eval'"] : []),
    ],
    // A nonce makes browsers ignore 'unsafe-inline', and the dev server injects bare <style> tags.
    'style-src': isDevelopment ? ["'self'", "'unsafe-inline'"] : ["'self'", `'nonce-${nonce}'`],
    'style-src-attr': ["'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'https://avatars.githubusercontent.com'],
    'font-src': ["'self'"],
    'connect-src': ["'self'", ...(isDevelopment ? ['ws:', 'wss:'] : [])],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

/** Headers that do not vary per request. */
export function staticSecurityHeaders(): Header[] {
  return [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  ];
}
