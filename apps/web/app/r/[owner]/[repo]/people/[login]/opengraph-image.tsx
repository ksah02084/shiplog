import { OG_SIZE } from '../../../../../../lib/og/cards';
import { personInRepoImage } from '../../../../../../lib/og/images';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'A contributor in a repository';

/** The person page's image: the same facts as the proof card; bots and unlinked people get the generic one. */
export default async function Image({
  params,
}: {
  params: Promise<{ owner: string; repo: string; login: string }>;
}) {
  return personInRepoImage(await params);
}
