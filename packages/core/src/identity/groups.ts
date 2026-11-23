import { getOrCreate, normalizeEmail } from '../util';
import { mostFrequentName } from './display-name';
import type { Mailmap } from './mailmap';
import { sanitizeGitName } from './sanitize';
import type { NameCount, RawAlias } from './types';

/** Emails that `.mailmap` maps to one canonical email: one identity group (METRICS §2.2 step 1). */
export interface IdentityGroup {
  /** Normalized canonical email after `.mailmap`; the group is keyed by it. */
  canonicalEmail: string;
  /** Aliases with normalized, unique emails, sorted by email. */
  aliases: RawAlias[];
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function mergeNames(entries: readonly RawAlias[]): NameCount[] {
  const totals = new Map<string, number>();
  for (const entry of entries) {
    const counted =
      entry.names.length > 0 ? entry.names : [{ name: entry.name, count: entry.commitCount }];
    for (const { name, count } of counted) {
      const clean = sanitizeGitName(name);
      if (clean !== '') totals.set(clean, (totals.get(clean) ?? 0) + count);
    }
  }
  return [...totals]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => byText(a.name, b.name));
}

interface Sample {
  sha: string;
  at: Date;
}

// The newer of two sample commits; ties go to the smaller sha.
function newerSample(current: Sample | null, candidate: Sample): Sample {
  if (current === null) return candidate;
  const diff = candidate.at.getTime() - current.at.getTime();
  return diff > 0 || (diff === 0 && candidate.sha < current.sha) ? candidate : current;
}

// Entries for one email can only differ by letter case or repeated input; combine them with
// total orders so the result does not depend on input order.
function mergeAliases(entries: readonly RawAlias[], email: string): RawAlias {
  let latest: Sample | null = null;
  let authored: Sample | null = null;
  let commitCount = 0;
  let firstSeenAt = (entries[0] as RawAlias).firstSeenAt;
  for (const entry of entries) {
    commitCount += entry.commitCount;
    if (entry.firstSeenAt < firstSeenAt) firstSeenAt = entry.firstSeenAt;
    latest = newerSample(latest, { sha: entry.sampleSha, at: entry.lastSeenAt });
    // The authored commit's own date is unknown; the entry's lastSeenAt orders entries.
    if (entry.authoredSampleSha !== null) {
      authored = newerSample(authored, { sha: entry.authoredSampleSha, at: entry.lastSeenAt });
    }
  }
  const names = mergeNames(entries);
  return {
    email,
    name: mostFrequentName(names.map(({ name, count }) => ({ name, commitCount: count }))) ?? '',
    names,
    sampleSha: (latest as Sample).sha,
    authoredSampleSha: authored?.sha ?? null,
    commitCount,
    firstSeenAt,
    lastSeenAt: (latest as Sample).at,
  };
}

/**
 * Normalizes and de-duplicates aliases, then groups them by their `.mailmap` canonical email.
 * Output order is independent of input order.
 */
export function buildGroups(aliases: readonly RawAlias[], mailmap: Mailmap): IdentityGroup[] {
  const byEmail = new Map<string, RawAlias[]>();
  for (const alias of aliases) {
    const email = normalizeEmail(alias.email);
    getOrCreate(byEmail, email, () => []).push(alias);
  }

  const groups = new Map<string, RawAlias[]>();
  for (const email of [...byEmail.keys()].sort(byText)) {
    const merged = mergeAliases(byEmail.get(email) ?? [], email);
    const canonicalEmail = normalizeEmail(mailmap.resolve(merged.name, email).email);
    getOrCreate(groups, canonicalEmail, () => []).push(merged);
  }
  return [...groups.keys()].sort(byText).map((canonicalEmail) => ({
    canonicalEmail,
    aliases: groups.get(canonicalEmail) ?? [],
  }));
}
