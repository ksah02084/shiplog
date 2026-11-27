import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound, permanentRedirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { withCanonicalRepo } from '../../../../lib/canonical-path';
import { getRepoByName } from '../../../../lib/data';
import { guardPersonAddress } from '../../../../lib/person-guard';
import { PATH_HEADER } from '../../../../lib/request-headers';
import { guardAreaAddress, guardPrAddress } from '../../../../lib/route-guards';
import { repoPath } from '../../../../lib/urls';
import { parseRepoParams } from '../../../../lib/view-params';

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Every page of a private repository is kept out of search engines (ARCHITECTURE 10): the robots
 * tag here, the `X-Robots-Tag` header from the proxy.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ owner: string; repo: string }>;
}): Promise<Metadata> {
  const { owner, repo } = await params;
  const target = parseRepoParams(owner, repo);
  const known = target ? await getRepoByName(target.owner, target.name) : null;
  return known?.isPrivate ? { robots: { index: false, follow: false } } : {};
}

/**
 * Validates the address before any page or `loading.tsx` streams, so a malformed repository name
 * gets a real 404 status instead of a 200 with the not-found screen, and a repository that was
 * renamed answers its old address with a real 308 to the canonical one (the rest of the path and
 * the query are kept), and a person, directory or pull request that is not in the live run gets a
 * real 404 or 308 (see `guardPersonAddress`, `guardAreaAddress`, `guardPrAddress`). Doing it here, above the loading boundary, is what makes the status codes
 * real: once a page has started streaming it is too late to change them.
 */
export default async function RepoLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ owner: string; repo: string }>;
}) {
  const { owner, repo } = await params;
  const target = parseRepoParams(owner, repo);
  if (!target) notFound();

  const known = await getRepoByName(target.owner, target.name);
  if (known && !(sameName(known.owner, target.owner) && sameName(known.name, target.name))) {
    const requested = (await headers()).get(PATH_HEADER);
    permanentRedirect(
      (requested ? withCanonicalRepo(requested, known) : null) ?? repoPath(known.owner, known.name),
    );
  }
  // A profile, directory or pull request that is not in the live run is a 404, decided here,
  // above the loading boundaries, so the status is real. Repositories without live data are the
  // page's business.
  if (known?.liveRunId) {
    const requested = (await headers()).get(PATH_HEADER);
    await guardPersonAddress(requested, known.liveRunId);
    await guardAreaAddress(requested, known.liveRunId);
    await guardPrAddress(requested, known.liveRunId);
  }
  return children;
}
