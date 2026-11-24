import type { AliasSource } from '@shiplog/core';
import { batched } from '@shiplog/core';
import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { Db } from '../client';
import { emailResolutions, personAliases } from '../schema';

export interface KnownAlias {
  emailHmac: string;
  personId: number;
  groupKey: string;
  source: AliasSource;
  displayName: string;
  commitCount: number;
  sampleCommitSha: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

/** Aliases already resolved for a repository, ordered by email hmac. */
export async function getKnownAliases(db: Db, repoId: number): Promise<KnownAlias[]> {
  return db
    .select({
      emailHmac: personAliases.emailHmac,
      personId: personAliases.personId,
      groupKey: personAliases.groupKey,
      source: personAliases.source,
      displayName: personAliases.displayName,
      commitCount: personAliases.commitCount,
      sampleCommitSha: personAliases.sampleCommitSha,
      firstSeenAt: personAliases.firstSeenAt,
      lastSeenAt: personAliases.lastSeenAt,
    })
    .from(personAliases)
    .where(eq(personAliases.repoId, repoId))
    .orderBy(personAliases.emailHmac);
}

const LOOKUP_BATCH_SIZE = 5000;

/**
 * Unexpired cached email resolutions among `hmacs`: email hmac to GitHub user id, `null` when a
 * previous lookup found no account. Expired entries are omitted so they are looked up again.
 */
export async function getCachedResolutions(
  db: Db,
  hmacs: readonly string[],
  now: Date,
): Promise<Map<string, number | null>> {
  const cached = new Map<string, number | null>();
  for await (const batch of batched(hmacs, LOOKUP_BATCH_SIZE)) {
    const rows = await db
      .select({
        emailHmac: emailResolutions.emailHmac,
        status: emailResolutions.status,
        githubUserId: emailResolutions.githubUserId,
      })
      .from(emailResolutions)
      .where(
        and(
          inArray(emailResolutions.emailHmac, batch),
          or(isNull(emailResolutions.expiresAt), gt(emailResolutions.expiresAt, now)),
        ),
      );
    for (const row of rows) {
      cached.set(row.emailHmac, row.status === 'resolved' ? row.githubUserId : null);
    }
  }
  return cached;
}
