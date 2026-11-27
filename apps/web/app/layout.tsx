import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { Footer } from '../components/layout/footer';
import { Header } from '../components/layout/header';
import { NonceBridge } from '../components/layout/nonce-bridge';
import { metadataBase } from '../lib/page-metadata';
import { SITE_DESCRIPTION, SITE_NAME } from '../lib/site';
import { parseTheme, THEME_COOKIE, themeAttribute } from '../lib/theme';
import '../styles/globals.css';

// Self-hosted variable fonts (no requests to Google at build or run time). Each family has a Latin
// file and a Latin Extended one (Polish, Czech, Hungarian, Romanian and so on). The extended file
// is a separate family further down the font stack: the browser only downloads it when a glyph
// is missing from the first, and `adjustFontFallback: false` keeps the size-adjusted Arial
// fallback from sitting between them and answering for those glyphs.
const inter = localFont({
  src: '../assets/fonts/inter-latin-wght-normal.woff2',
  variable: '--font-inter',
  weight: '100 900',
  display: 'swap',
  adjustFontFallback: false,
});
const interExt = localFont({
  src: '../assets/fonts/inter-latin-ext-wght-normal.woff2',
  variable: '--font-inter-ext',
  weight: '100 900',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
});
const jetbrainsMono = localFont({
  src: '../assets/fonts/jetbrains-mono-latin-wght-normal.woff2',
  variable: '--font-jetbrains-mono',
  weight: '100 800',
  display: 'swap',
  adjustFontFallback: false,
});
const jetbrainsMonoExt = localFont({
  src: '../assets/fonts/jetbrains-mono-latin-ext-wght-normal.woff2',
  variable: '--font-jetbrains-mono-ext',
  weight: '100 800',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
});

const FONT_VARIABLES = [inter, interExt, jetbrainsMono, jetbrainsMonoExt]
  .map((font) => font.variable)
  .join(' ');

export function generateMetadata(): Metadata {
  return {
    // Resolves the relative address of every generated image to the public URL.
    metadataBase: metadataBase() ?? null,
    title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
    description: SITE_DESCRIPTION,
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The root layout reads the theme cookie, so the first paint already has the right colours.
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  // Set by proxy.ts for this request's CSP.
  const nonce = (await headers()).get('x-nonce');
  return (
    <html lang="en" data-theme={themeAttribute(theme)} className={FONT_VARIABLES}>
      <body className="flex min-h-screen flex-col">
        <a
          href="#main"
          className="sr-only rounded-md bg-accent px-3 py-2 text-accent-fg focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50"
        >
          Skip to content
        </a>
        <Header theme={theme} />
        <main id="main" className="mx-auto w-full max-w-content flex-1 px-6 py-8">
          {children}
        </main>
        <Footer />
        {nonce ? <NonceBridge nonce={nonce} /> : null}
      </body>
    </html>
  );
}
