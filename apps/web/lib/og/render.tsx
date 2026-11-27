import 'server-only';
import { ImageResponse } from 'next/og';
import type { ReactElement } from 'react';
import { GenericImage, OG_SIZE } from './cards';
import { loadOgFonts } from './fonts';

/** What every image endpoint answers with (ROADMAP Task 15): an hour in any cache. */
export const OG_CACHE_CONTROL = 'public, max-age=3600';
/**
 * What the generic fallback for a failure answers with: the failure may be transient (a database
 * hiccup), so a shared link must not keep the generic image for an hour.
 */
export const OG_ERROR_CACHE_CONTROL = 'no-store';

/**
 * Renders an element as a 1200 x 630 PNG with the bundled fonts and the image cache header. The
 * renderer downloads an emoji image or a font for any character the bundled fonts lack, so every
 * string reaching an element goes through `ogText` first (`text.ts`), and a test asserts that no
 * request is made.
 */
export async function renderOg(
  element: ReactElement,
  cacheControl: string = OG_CACHE_CONTROL,
): Promise<Response> {
  const fonts = await loadOgFonts();
  return new ImageResponse(element, {
    ...OG_SIZE,
    fonts,
    headers: { 'Cache-Control': cacheControl },
  });
}

/** The image of the product itself: no data. */
export function renderGeneric(cacheControl: string = OG_CACHE_CONTROL): Promise<Response> {
  return renderOg(<GenericImage />, cacheControl);
}

/**
 * Renders what `build` returns, or the generic image when it returns null (nothing to show or
 * nothing that may be shown: cacheable for an hour like any image) or throws (an unreadable
 * database must not turn a shared link into a broken image; that answer is `no-store`, because it
 * may be transient). The failure is passed to `onError` for logging.
 */
export async function renderOrGeneric(
  build: () => Promise<ReactElement | null>,
  onError: (error: unknown) => void,
): Promise<Response> {
  try {
    const element = await build();
    return element ? await renderOg(element) : await renderGeneric();
  } catch (error) {
    onError(error);
    return renderGeneric(OG_ERROR_CACHE_CONTROL);
  }
}
