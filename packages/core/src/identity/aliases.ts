import { parseCoAuthorTrailer } from '../history';
import type { IdentityCommit } from '../types';
import { normalizeEmail } from '../util';
import { mostFrequentName } from './display-name';
import { sanitizeGitName } from './sanitize';
import type { RawAlias } from './types';

interface Sample {
  sha: string;
  at: Date;
}

interface Acc {
  names: Map<string, number>;
  commitCount: number;
  firstSeenAt: Date;
  latest: Sample;
  authored: Sample | null;
}

// The newer of two sample commits; ties go to the smaller sha so order never matters.
function newer(current: Sample | null, candidate: Sample): Sample {
  if (current === null) return candidate;
  const diff = candidate.at.getTime() - current.at.getTime();
  return diff > 0 || (diff === 0 && candidate.sha < current.sha) ? candidate : current;
}

interface Identity {
  name: string;
  email: string;
  isAuthor: boolean;
}

function identitiesOf(commit: IdentityCommit): Identity[] {
  const identities: Identity[] = [
    { name: commit.authorName, email: commit.authorEmail, isAuthor: true },
  ];
  for (const trailer of commit.coAuthorTrailers) {
    const parsed = parseCoAuthorTrailer(trailer);
    if (parsed) identities.push({ ...parsed, isAuthor: false });
  }
  return identities;
}

/**
 * Collects one alias per distinct normalized email from commits (METRICS §2.4): the git author
 * and each distinct `Co-authored-by` identity count once per commit; the committer is never
 * credited. `authoredSampleSha` is set only for emails that authored a commit, because the
 * GitHub lookup identifies the commit author. Names are sanitized (`sanitizeGitName`). Output
 * is sorted by email.
 */
export async function aliasesFromCommits(
  commits: AsyncIterable<IdentityCommit> | Iterable<IdentityCommit>,
): Promise<RawAlias[]> {
  const accs = new Map<string, Acc>();
  for await (const commit of commits) {
    const sample = { sha: commit.sha, at: commit.authoredAt };
    const seen = new Set<string>();
    for (const { name, email, isAuthor } of identitiesOf(commit)) {
      const normalized = normalizeEmail(email);
      if (normalized === '' || seen.has(normalized)) continue;
      seen.add(normalized);
      const acc = accs.get(normalized) ?? {
        names: new Map<string, number>(),
        commitCount: 0,
        firstSeenAt: commit.authoredAt,
        latest: sample,
        authored: null,
      };
      const clean = sanitizeGitName(name);
      if (clean !== '') acc.names.set(clean, (acc.names.get(clean) ?? 0) + 1);
      acc.commitCount += 1;
      if (commit.authoredAt < acc.firstSeenAt) acc.firstSeenAt = commit.authoredAt;
      acc.latest = newer(acc.latest, sample);
      if (isAuthor) acc.authored = newer(acc.authored, sample);
      accs.set(normalized, acc);
    }
  }
  return [...accs]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([email, acc]) => {
      const names = [...acc.names]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return {
        email,
        name:
          mostFrequentName(names.map(({ name, count }) => ({ name, commitCount: count }))) ?? '',
        names,
        sampleSha: acc.latest.sha,
        authoredSampleSha: acc.authored?.sha ?? null,
        commitCount: acc.commitCount,
        firstSeenAt: acc.firstSeenAt,
        lastSeenAt: acc.latest.at,
      };
    });
}
