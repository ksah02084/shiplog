import 'server-only';
import { getRepoByName } from './data';

/**
 * A repository page's title. The page of a private repository says nothing about it in its title
 * (no name, no directory, no person): the tab, history and link previews of a deployment that
 * other people can reach must not carry it. `generic` is that title; `named` builds the usual one
 * from the repository's `owner/name`.
 */
export async function repoPageTitle(
  target: { owner: string; name: string },
  named: (repoName: string) => string,
  generic: string,
): Promise<string> {
  const known = await getRepoByName(target.owner, target.name);
  return known?.isPrivate ? generic : named(`${target.owner}/${target.name}`);
}
