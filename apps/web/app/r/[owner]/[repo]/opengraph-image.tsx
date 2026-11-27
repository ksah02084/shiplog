import { OG_SIZE } from '../../../../lib/og/cards';
import { repoDashboardImage } from '../../../../lib/og/images';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'A repository analyzed with ShipLog';

/** The dashboard's image (also the default for the repository's other pages). */
export default async function Image({
  params,
}: {
  params: Promise<{ owner: string; repo: string }>;
}) {
  return repoDashboardImage(await params);
}
