export const SITE_NAME = 'ShipLog';
export const SITE_DESCRIPTION =
  'Evidence-based contribution analysis for any public GitHub repository.';

/**
 * `path` (starting with `/`) on the public base URL (`APP_BASE_URL`): the absolute address that is
 * copied, shared and named as canonical. A base URL with a path prefix keeps it; a trailing slash
 * is ignored.
 */
export function absoluteUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}
