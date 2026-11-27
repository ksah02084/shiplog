import { OG_SIZE } from '../../../../../../lib/og/cards';
import { personInRepoImage } from '../../../../../../lib/og/images';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'Proof of contribution';

/** The proof card's image (UI 4.9). Private repositories and unknown addresses get the generic image. */
export default async function Image({
  params,
}: {
  params: Promise<{ login: string; owner: string; repo: string }>;
}) {
  return personInRepoImage(await params);
}
