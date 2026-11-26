import {
  aliasesFromCommits,
  hmacEmail,
  parseMailmap,
  type RunWarning,
  resolveIdentities,
} from '@shiplog/core';
import { getCachedResolutions } from '@shiplog/db/read';
import { writeIdentityResolution } from '@shiplog/db/write';
import { logIdentities, readFileAtHead } from '@shiplog/git';
import { createLookupLogins, createResolveEmails } from '@shiplog/github';
import type { StageFn } from '../pipeline/types';
import { repoDirFor, requireHeadSha, requireRepo, take } from './support';

/**
 * Stage 3: turns the emails in history into people (METRICS §2.2-§2.3). History is read again
 * because raw emails are never stored (ADR 0011): they live in memory here, are mapped through
 * `.mailmap`, noreply rules, the `email_resolutions` cache and batched GitHub lookups, and only
 * their HMACs are written. Reads `email_resolutions`; writes `people`, `person_aliases` and
 * `email_resolutions`. The same newest `MAX_COMMITS` as the history scan are considered.
 */
export const resolvingIdentities: StageFn = async (ctx) => {
  const { deps, signal, log } = ctx;
  const { db, git, github, config, clock } = deps;
  const repo = requireRepo(ctx);
  const head = requireHeadSha(ctx);
  const repoDir = repoDirFor(config.dataDir, repo.id);
  const hmac = (email: string) => hmacEmail(config.emailHmacKey, email);

  await ctx.progress({ done: 0, total: null, label: 'Collecting contributor emails' });
  const mailmap = parseMailmap((await readFileAtHead(git, repoDir, '.mailmap', { signal })) ?? '');
  const aliases = await aliasesFromCommits(
    take(logIdentities(git, repoDir, head, { signal }), config.maxCommits),
  );

  await ctx.progress({ done: 0, total: aliases.length, label: 'Matching contributors' });
  const now = clock.now();
  const cached = await getCachedResolutions(
    db,
    aliases.map((alias) => hmac(alias.email)),
    now,
  );
  const repoRef = { owner: repo.owner, name: repo.name };
  const resolution = await resolveIdentities(
    { aliases, mailmap, cached, hmac },
    {
      resolveEmails: createResolveEmails(github, repoRef, { signal }),
      lookupLogins: createLookupLogins(github, { signal }),
    },
  );
  await writeIdentityResolution(db, { repoId: repo.id, resolution, now });

  // An email that authored commits, has no known account and was never answered by a lookup is
  // "unchecked" (the lookup did not run); it is retried on the next run.
  const authored = new Set(
    aliases.filter((alias) => alias.authoredSampleSha !== null).map((alias) => hmac(alias.email)),
  );
  const answered = new Set(resolution.resolutions.map((draft) => draft.emailHmac));
  const unchecked = resolution.aliases.filter(
    (alias) =>
      alias.source === 'unresolved' &&
      authored.has(alias.emailHmac) &&
      !answered.has(alias.emailHmac) &&
      !cached.has(alias.emailHmac),
  ).length;

  log.info(
    { aliases: aliases.length, people: resolution.people.length, unchecked },
    'identities resolved',
  );
  if (unchecked > 0) {
    const warning: RunWarning = {
      code: 'identities_partially_resolved',
      message: 'Some contributors could not be matched to GitHub accounts.',
      data: { unchecked },
    };
    return { status: 'degraded', warnings: [warning] };
  }
  return { status: 'done' };
};
