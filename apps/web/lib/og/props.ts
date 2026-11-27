import { METRIC_REGISTRY, type MetricId } from '@shiplog/core';
import type { Profile, ProofCard, RepoOgFacts } from '@shiplog/db/read';
import { formatDate, formatInteger, formatPeriod, formatShare } from '../format';
import type { OgFact, PersonOgProps, ProfileOgProps, RepoOgProps } from './cards';
import { ogName, ogText } from './text';

// Turns the read DTOs into the plain strings an image draws: labels from the metric registry, every
// user-supplied string exactly drawable and short, or replaced or left out (`ogText`). Pure, so the limits are unit-tested.

const NAME_MAX = 30;
const REPO_MAX = 46;
const AREA_MAX = 26;
const DESCRIPTION_MAX = 110;
const PROFILE_REPOS = 4;

const label = (id: MetricId) => METRIC_REGISTRY[id].label;
const fact = (id: MetricId, value: string, note?: string): OgFact =>
  note === undefined ? { label: label(id), value } : { label: label(id), value, note };

/** `owner/name`, drawable and at most `REPO_MAX` characters. */
export const repoLabel = (owner: string, name: string) =>
  ogText(`${owner}/${name}`, REPO_MAX) || 'repository';

/** The proof card (and the person page) image: UI 4.9 facts that fit, all time. */
export function personImageProps(
  card: ProofCard,
  repo: { owner: string; name: string },
): PersonOgProps {
  const { person, facts } = card;
  return {
    name: ogName(person.displayName, person.login, NAME_MAX),
    login: person.login ? ogText(person.login, NAME_MAX) || null : null,
    repo: repoLabel(repo.owner, repo.name),
    period: formatPeriod(card.period.first, card.period.last),
    areas: card.topAreas
      .map((area) => ogText(area.path === '' ? '(root)' : area.path, AREA_MAX))
      .filter((area) => area !== ''),
    facts: [
      fact('prs_merged', formatInteger(facts.prsMerged)),
      fact('reviews_substantive', formatInteger(facts.reviewsSubstantive)),
      fact('surviving_share', formatShare(facts.survivingShare), 'as of HEAD'),
      fact('active_weeks', formatInteger(facts.activeWeeks)),
    ],
    asOf: formatDate(card.run.finishedAt),
  };
}

/** The repository dashboard's image. */
export function repoImageProps(
  repo: { owner: string; name: string; description: string | null },
  facts: RepoOgFacts,
): RepoOgProps {
  return {
    repo: repoLabel(repo.owner, repo.name),
    description: ogText(repo.description ?? '', DESCRIPTION_MAX),
    facts: [
      fact('contributors', formatInteger(facts.contributors)),
      fact('prs_merged', formatInteger(facts.prsMerged)),
      fact('commits', formatInteger(facts.commits)),
      {
        label: 'Active since',
        value: facts.firstCommitAt ? String(facts.firstCommitAt.getUTCFullYear()) : '—',
      },
    ],
    asOf: formatDate(facts.asOf),
  };
}

/** The cross-repository profile's image: additive totals under their "Sum across N" label. */
export function profileImageProps(profile: Profile): ProfileOgProps {
  const { person, totals } = profile;
  const shown = profile.repos.slice(0, PROFILE_REPOS);
  const repositories = `${formatInteger(totals.repositories)} ${totals.repositories === 1 ? 'repository' : 'repositories'}`;
  return {
    name: ogName(person.displayName, person.login, NAME_MAX),
    login: person.login ? ogText(person.login, NAME_MAX) || null : null,
    repos: shown.map((repo) => repoLabel(repo.owner, repo.name)),
    moreRepos: Math.max(0, profile.repos.length - shown.length),
    facts: [
      fact('prs_merged', formatInteger(totals.prsMerged)),
      fact('reviews_substantive', formatInteger(totals.reviewsSubstantive)),
      fact('issues_closed', formatInteger(totals.issuesClosed)),
    ],
    period: formatPeriod(profile.period.first, profile.period.last),
    totalsLabel: `Sum across ${repositories}`,
  };
}
