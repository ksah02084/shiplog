import type { CommandSearchResult } from '@shiplog/db/read';
import { areaPath, personPath, profilePath, prPath, repoPath } from './urls';

// Turns the search read's DTO into what the command menu lists: groups of plain-text items with
// the link each leads to. Every href comes from `lib/urls.ts`. Pure, so it is unit-tested.

export type SearchGroupId = 'people' | 'areas' | 'prs' | 'repos';

export interface SearchItem {
  /** Unique within the menu; cmdk uses it as the item's value. */
  key: string;
  /** Plain text: React escapes it, nothing here is markup. */
  label: string;
  detail: string | null;
  href: string;
  /** Paths and numbers read as code. */
  mono: boolean;
}

export interface SearchGroup {
  id: SearchGroupId;
  label: string;
  items: SearchItem[];
}

/** The groups of a result, empty ones left out. `range` is kept on person and area links. */
export function toSearchGroups(
  result: CommandSearchResult,
  options: { range: string; numeric: boolean },
): SearchGroup[] {
  const { range } = options;
  if (result.scope === 'global') {
    return nonEmpty([
      {
        id: 'repos',
        label: 'Repositories',
        items: result.repos.map((repo) => ({
          key: `repo:${repo.owner}/${repo.name}`,
          label: `${repo.owner}/${repo.name}`,
          detail: repo.description,
          href: repoPath(repo.owner, repo.name),
          mono: true,
        })),
      },
      {
        id: 'people',
        label: 'People',
        items: result.people.map((person) => ({
          key: `person:${person.identity}`,
          label: person.displayName,
          detail: `@${person.identity}`,
          href: profilePath(person.identity),
          mono: false,
        })),
      },
    ]);
  }
  const { owner, name } = result.repo;
  const people: SearchGroup = {
    id: 'people',
    label: 'People',
    items: result.people.map((person) => ({
      key: `person:${person.personId}`,
      label: person.displayName,
      detail: person.isBot
        ? 'Bot'
        : person.isUnlinked
          ? 'No GitHub account'
          : `@${person.identity}`,
      href: personPath(owner, name, person.identity, { range }),
      mono: false,
    })),
  };
  const areas: SearchGroup = {
    id: 'areas',
    label: 'Areas',
    items: result.areas.map((area) => ({
      key: `area:${area.path}`,
      label: area.path,
      detail: area.isModule ? 'Module' : null,
      href: areaPath(owner, name, area.path, { range }),
      mono: true,
    })),
  };
  const prs: SearchGroup = {
    id: 'prs',
    label: 'Pull requests',
    items: result.prs.map((pr) => ({
      key: `pr:${pr.number}`,
      label: `#${pr.number} ${pr.title}`,
      detail: pr.state === 'merged' ? null : pr.state === 'open' ? 'Open' : 'Closed, not merged',
      href: prPath(owner, name, pr.number),
      mono: false,
    })),
  };
  // A number names a PR first.
  return nonEmpty(options.numeric ? [prs, people, areas] : [people, areas, prs]);
}

const nonEmpty = (groups: SearchGroup[]): SearchGroup[] =>
  groups.filter((group) => group.items.length > 0);
