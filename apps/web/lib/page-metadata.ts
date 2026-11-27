import 'server-only';
import type { Metadata } from 'next';
import { getWebConfig } from './config';
import { absoluteUrl, SITE_NAME } from './site';

/** The public base URL as a `URL`, for the root layout's `metadataBase`. */
export function metadataBase(): URL | undefined {
  // `next build` renders without the runtime environment; every request has it.
  if (process.env.NEXT_PHASE === 'phase-production-build') return undefined;
  return new URL(getWebConfig().appBaseUrl);
}

/** The absolute canonical address of a path, on `APP_BASE_URL`. */
export function canonicalUrl(path: string): string {
  return absoluteUrl(getWebConfig().appBaseUrl, path);
}

interface PageMetadataInput {
  title: string;
  description: string;
  /** The canonical path, without the view parameters that do not change what the page is. */
  path: string;
  /** Private repositories: `<meta name="robots" content="noindex, nofollow">` (the header is set by the proxy). */
  noindex?: boolean;
}

/**
 * Title, description, canonical URL and the `og:*` and `twitter:*` tags of a page. The image comes
 * from the segment's `opengraph-image` file, which Next adds to both the Open Graph and the
 * Twitter tags; this only has to say that the card is a large image.
 */
export function pageMetadata({ title, description, path, noindex }: PageMetadataInput): Metadata {
  const url = canonicalUrl(path);
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, siteName: SITE_NAME, type: 'website' },
    twitter: { card: 'summary_large_image', title, description },
    ...(noindex ? { robots: { index: false, follow: false } } : {}),
  };
}
