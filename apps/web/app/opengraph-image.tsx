import { OG_SIZE } from '../lib/og/cards';
import { renderGeneric } from '../lib/og/render';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'ShipLog';

/** The site's own image, for every page that has none of its own. No data. */
export default function Image() {
  return renderGeneric();
}
