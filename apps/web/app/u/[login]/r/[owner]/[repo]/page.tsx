import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Page } from '../../../../../../components/layout/page';
import { ProofActions } from '../../../../../../components/proof/proof-actions';
import { ProofCardView } from '../../../../../../components/proof/proof-card';
import { getProfileUser, getProofCardOfRun, getRepoByName } from '../../../../../../lib/data';
import { formatInteger, formatShare } from '../../../../../../lib/format';
import { canonicalUrl, pageMetadata } from '../../../../../../lib/page-metadata';
import {
  methodologyPath,
  OG_IMAGE_SEGMENT,
  personPath,
  proofCardPath,
} from '../../../../../../lib/urls';
import { decodeSegment, parseRepoParams } from '../../../../../../lib/view-params';

interface PageProps {
  params: Promise<{ login: string; owner: string; repo: string }>;
}

/** What the page needs, or null when there is no such card (the layout answers 404 first). */
async function load(params: Awaited<PageProps['params']>) {
  const target = parseRepoParams(params.owner, params.repo);
  if (!target) return null;
  const repo = await getRepoByName(target.owner, target.name);
  const user = await getProfileUser(decodeSegment(params.login));
  if (!repo?.liveRunId || !user) return null;
  const card = await getProofCardOfRun(repo.liveRunId, user.personId);
  return card ? { repo, user, card } : null;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const found = await load(await params);
  if (!found) return { title: 'Not found' };
  const { repo, user, card } = found;
  const path = proofCardPath(user.identity, repo.owner, repo.name);
  // A private repository's card says nothing about it in the tags a link preview reads: no name,
  // no figures. The page is not indexed and its image is the generic one.
  if (repo.isPrivate) {
    return pageMetadata({
      title: 'Proof card',
      description: 'A contribution summary on ShipLog.',
      path,
      noindex: true,
    });
  }
  const { facts } = card;
  return pageMetadata({
    title: `${user.displayName} · ${repo.owner}/${repo.name}`,
    description: `${user.displayName} merged ${formatInteger(facts.prsMerged)} pull requests and left ${formatInteger(facts.reviewsSubstantive)} substantive reviews in ${repo.owner}/${repo.name}; ${formatShare(facts.survivingShare)} of its current code (as of HEAD). Counts from pull request history, not a score.`,
    path,
  });
}

/**
 * The shareable proof card `/u/:login/r/:owner/:repo` (UI 4.9). Server component; the layout has
 * answered 404 and 308 already. A private repository's card renders (the operator restricts who
 * reaches the deployment) but is not indexed and offers no image.
 */
export default async function ProofCardPage({ params }: PageProps) {
  const found = await load(await params);
  if (!found) notFound();
  const { repo, user, card } = found;
  const path = proofCardPath(user.identity, repo.owner, repo.name);
  return (
    <Page>
      <ProofActions
        canonicalUrl={canonicalUrl(path)}
        imageHref={repo.isPrivate ? null : `${path}${OG_IMAGE_SEGMENT}`}
        isPrivate={repo.isPrivate}
        imageFilename={`${user.identity}-${repo.owner}-${repo.name}-proof-card.png`
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '-')}
      />
      <ProofCardView
        card={card}
        repo={repo}
        canonicalUrl={canonicalUrl(path)}
        methodologyUrl={canonicalUrl(methodologyPath())}
        profileUrl={canonicalUrl(personPath(repo.owner, repo.name, user.identity))}
      />
    </Page>
  );
}
