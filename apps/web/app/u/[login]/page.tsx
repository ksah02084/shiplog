import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { Page } from '../../../components/layout/page';
import { ProfileHeader } from '../../../components/profile/profile-header';
import { RepoCards, Totals } from '../../../components/profile/repo-cards';
import { getProfile } from '../../../lib/data';
import { formatInteger } from '../../../lib/format';
import { canonicalUrl, pageMetadata } from '../../../lib/page-metadata';
import { parseProfileView } from '../../../lib/profile-params';
import { profilePath } from '../../../lib/urls';
import { decodeSegment, type SearchParams } from '../../../lib/view-params';

interface PageProps {
  params: Promise<{ login: string }>;
  searchParams: Promise<SearchParams>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const slug = decodeSegment((await params).login);
  const profile = await getProfile(slug, 'all');
  if (!profile) return { title: 'Not found' };
  const { person, totals } = profile;
  const repositories = `${formatInteger(totals.repositories)} ${totals.repositories === 1 ? 'repository' : 'repositories'}`;
  return pageMetadata({
    title: person.login ? `${person.displayName} (@${person.login})` : person.displayName,
    description: `Sum across ${repositories}: ${formatInteger(totals.prsMerged)} merged pull requests and ${formatInteger(totals.reviewsSubstantive)} substantive reviews. Counts from pull request history, not a score.`,
    path: profilePath(person.identity),
  });
}

/**
 * The cross-repository profile `/u/:login` (UI 4.8). Server component: the layout has already
 * answered 404 for anyone without a public repository and 308 for a non-canonical login, so this
 * reads the profile (the same memoized read) and renders one card per public repository and the
 * labeled totals. Only the range picker and the copy button are client components. There is no
 * `loading.tsx`: the layout's guard has read the data before this renders, so a skeleton would
 * never show, and without one the whole page is in the first HTML (readable without JavaScript).
 */
export default async function ProfilePage({ params, searchParams }: PageProps) {
  const slug = decodeSegment((await params).login);
  const parsed = parseProfileView(await searchParams);
  if (parsed.requestedQuery !== parsed.canonicalQuery) {
    permanentRedirect(`${profilePath(slug)}${parsed.canonicalQuery}`);
  }
  const profile = await getProfile(slug, parsed.range);
  if (!profile) notFound();
  return (
    <Page>
      <ProfileHeader
        profile={profile}
        canonicalUrl={canonicalUrl(profilePath(profile.person.identity, { range: profile.range }))}
      />
      <Totals profile={profile} />
      <RepoCards profile={profile} />
    </Page>
  );
}
