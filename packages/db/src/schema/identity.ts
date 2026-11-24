import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from 'drizzle-orm/pg-core';
import { bigintNumber, shaCheck, timestamptz } from './columns';
import { aliasSource, personKind } from './enums';
import { repos } from './repos';

export const people = pgTable(
  'people',
  {
    id: bigintNumber().primaryKey().generatedAlwaysAsIdentity(),
    kind: personKind().notNull(),
    githubUserId: bigintNumber().unique('people_github_user_id_key'),
    login: text(),
    // When another account takes over a login, the old row's login is set to null.
    loginLower: text().generatedAlwaysAs(sql`lower(login)`).unique('people_login_lower_key'),
    displayName: text().notNull(),
    avatarUrl: text(),
    // HMAC of the canonical email, for unlinked people and bots.
    unlinkedKey: text().unique('people_unlinked_key_key'),
    // Set when this unlinked person was found to be the linked person it points to (identity
    // upgrade, ROADMAP Task 16). Follow the chain to the canonical person; merged rows are never
    // listed and are deleted once nothing references them.
    mergedIntoPersonId: bigintNumber().references((): AnyPgColumn => people.id),
    createdAt: timestamptz().notNull().defaultNow(),
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    check(
      'people_identity_check',
      sql`${t.githubUserId} is not null or ${t.unlinkedKey} is not null`,
    ),
    index('people_login_trgm_idx').using('gin', t.login.op('gin_trgm_ops')),
    index('people_display_name_trgm_idx').using('gin', t.displayName.op('gin_trgm_ops')),
    index('people_merged_into_idx')
      .on(t.mergedIntoPersonId)
      .where(sql`${t.mergedIntoPersonId} is not null`),
    check('people_not_merged_into_self_check', sql`${t.mergedIntoPersonId} <> ${t.id}`),
  ],
);

export const emailResolutions = pgTable('email_resolutions', {
  emailHmac: text().primaryKey(),
  githubUserId: bigintNumber(),
  // `resolved` | `not_found`
  status: text().notNull(),
  source: aliasSource().notNull(),
  checkedAt: timestamptz().notNull(),
  expiresAt: timestamptz(),
});

export const personAliases = pgTable(
  'person_aliases',
  {
    repoId: bigintNumber()
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    emailHmac: text().notNull(),
    personId: bigintNumber()
      .notNull()
      .references(() => people.id),
    groupKey: text().notNull(),
    source: aliasSource().notNull(),
    displayName: text().notNull(),
    commitCount: integer().notNull(),
    sampleCommitSha: text().notNull(),
    firstSeenAt: timestamptz().notNull(),
    lastSeenAt: timestamptz().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.emailHmac] }),
    index('person_aliases_repo_id_person_id_idx').on(t.repoId, t.personId),
    shaCheck('person_aliases_sample_commit_sha_check', t.sampleCommitSha),
  ],
);
