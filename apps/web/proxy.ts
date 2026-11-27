import { type NextRequest, NextResponse } from 'next/server';
import { canonicalAreaRedirect } from './lib/area-params';
import { canonicalListRedirect } from './lib/list-view';
import { canonicalPersonRedirect } from './lib/person-params';
import { isPrivateRepoPath } from './lib/private-repos';
import { canonicalProfileRedirect } from './lib/profile-params';
import { PATH_HEADER } from './lib/request-headers';
import { contentSecurityPolicy } from './lib/security-headers';

/** A path with a broken percent escape (`/areas/100%`) names nothing: the router cannot decode it. */
function hasBrokenEscape(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return false;
  } catch {
    return true;
  }
}

/**
 * Sets a per-request CSP nonce (Next.js 16 `proxy`, formerly middleware). The policy goes on the
 * request too, which is how Next.js finds the nonce and stamps it on its own scripts, and on the
 * response, which is what the browser enforces. It also tells layouts which path was requested
 * (the repository layout redirects renamed repositories before any page streams). Pages of a
 * private repository also get `X-Robots-Tag: noindex`. Runs for pages and the API alike.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname, searchParams } = request.nextUrl;
  // A dashboard, people, person or area URL with a non-canonical query is redirected here, before
  // any page or loading boundary streams, so it is a real 308 (the pages repeat the check as a
  // fallback).
  const search: Record<string, string | string[]> = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    search[key] = values.length === 1 ? (values[0] as string) : values;
  }
  const canonical =
    request.method === 'GET' && !hasBrokenEscape(pathname)
      ? (canonicalListRedirect(pathname, search) ??
        canonicalPersonRedirect(pathname, search) ??
        canonicalProfileRedirect(pathname, search) ??
        canonicalAreaRedirect(pathname, search))
      : null;
  if (canonical) return NextResponse.redirect(new URL(canonical, request.url), 308);

  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV !== 'production');

  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set(PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  headers.set('Content-Security-Policy', policy);

  // A path with a broken escape is answered with the not-found page; left to the router it would
  // be a 500.
  const response = hasBrokenEscape(pathname)
    ? NextResponse.rewrite(new URL('/_not-found', request.url), {
        request: { headers },
        status: 404,
      })
    : NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  // Every page and image of a private repository is kept out of search engines.
  if (!hasBrokenEscape(pathname) && (await isPrivateRepoPath(pathname))) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  return response;
}

export const config = {
  // Static build output and the favicon are not documents; everything else gets the policy.
  matcher: '/((?!_next/static|_next/image|favicon.ico).*)',
};
