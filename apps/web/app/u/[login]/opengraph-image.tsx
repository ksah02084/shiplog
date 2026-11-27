import { OG_SIZE } from '../../../lib/og/cards';
import { profileImage } from '../../../lib/og/images';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'A contributor across repositories';

/** The profile's image: sums of additive counts across the public repositories. */
export default async function Image({ params }: { params: Promise<{ login: string }> }) {
  return profileImage(await params);
}
