import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { guardProfileAddress } from '../../../lib/profile-guard';
import { PATH_HEADER } from '../../../lib/request-headers';

/**
 * Validates the address before any page or `loading.tsx` streams, so an unknown, bot or unlinked
 * login gets a real 404 and a non-canonical one a real 308 (see `guardProfileAddress`).
 */
export default async function ProfileLayout({ children }: { children: ReactNode }) {
  await guardProfileAddress((await headers()).get(PATH_HEADER));
  return children;
}
