import 'server-only';
import { notFound, permanentRedirect } from 'next/navigation';
import { withCanonicalPerson } from './canonical-path';
import { getPersonRef } from './data';
import { decodeSegment } from './view-params';

const PERSON_PATH = /^\/r\/[^/?#]+\/[^/?#]+\/people\/(?<slug>[^/?#]+)\/?(?:[?#].*)?$/;

/** The person slug of a requested profile path, or null when the path is not a profile. */
export function personSlugOf(requested: string | null): string | null {
  const slug = requested ? PERSON_PATH.exec(requested)?.groups?.slug : undefined;
  return slug === undefined ? null : decodeSegment(slug);
}

/**
 * Validates a profile address before anything streams (called from the repository layout, which
 * sits above every `loading.tsx`): an unknown or malformed person gets a real 404, and a
 * non-canonical address (a `~id` for someone who has a login, or another casing) a real 308 to the
 * canonical one, the query kept. A segment's own layout would run inside the `people` loading
 * boundary, after the 200 status was sent, which is why this lives one level up.
 */
export async function guardPersonAddress(requested: string | null, runId: string): Promise<void> {
  const slug = personSlugOf(requested);
  if (slug === null || requested === null) return;
  const person = await getPersonRef(runId, slug);
  if (!person) notFound();
  if (person.identity !== slug) {
    const to = withCanonicalPerson(requested, person.identity);
    if (to) permanentRedirect(to);
  }
}
