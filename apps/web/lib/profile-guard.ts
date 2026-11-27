import 'server-only';
import { notFound, permanentRedirect } from 'next/navigation';
import { getProfile, getProfileUser, getProofCardOfRun, getRepoByName } from './data';
import { parseProfileAddress } from './profile-address';
import { parseProfileView } from './profile-params';
import { profilePath, proofCardPath } from './urls';
import { parseRepoParams } from './view-params';

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Validates a `/u/...` address before anything streams (called from the profile layout, which sits
 * above every `loading.tsx`): an unknown login, a bot, an unlinked identity or a user with no public
 * repository gets a real 404; so does a proof card for a repository or a person that is not in its
 * live run. A login in another casing, `~<id>` for a user who has a login, or a renamed repository
 * gets a real 308 to the canonical address, the query kept. The data the page needs is read here
 * through per-request caches, so the page repeats nothing.
 */
export async function guardProfileAddress(requested: string | null): Promise<void> {
  const address = parseProfileAddress(requested);
  if (!address) return;
  const user = await getProfileUser(address.slug);
  if (!user) notFound();

  if (!address.repo) {
    const to = `${profilePath(user.identity)}${address.query}`;
    if (user.identity !== address.slug) permanentRedirect(to);
    const search = Object.fromEntries(new URLSearchParams(address.query));
    if (!(await getProfile(user.identity, parseProfileView(search).range))) notFound();
    return;
  }

  const target = parseRepoParams(address.repo.owner, address.repo.name);
  if (!target) notFound();
  const repo = await getRepoByName(target.owner, target.name);
  if (!repo?.liveRunId) notFound();
  const renamed = !(sameName(repo.owner, target.owner) && sameName(repo.name, target.name));
  if (renamed || user.identity !== address.slug) {
    permanentRedirect(`${proofCardPath(user.identity, repo.owner, repo.name)}${address.query}`);
  }
  if (!(await getProofCardOfRun(repo.liveRunId, user.personId))) notFound();
}
