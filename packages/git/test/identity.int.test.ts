import {
  aliasesFromCommits,
  type GithubActor,
  hmacEmail,
  parseMailmap,
  resolveIdentities,
} from '@shiplog/core';
import { describe, expect, it } from 'vitest';
import { logCommits, readFileAtHead } from '../src';
import { buildScenario, type ScenarioName } from './fixtures/scenarios';
import { collect, newRunner, opts } from './helpers/git';

const git = newRunner();
const hmac = (email: string) => hmacEmail('git-identity-test-key-git-identity-test', email);

/** Real history and real `.mailmap` of a fixture scenario through identity resolution. */
async function resolveScenario(
  name: ScenarioName,
  ports: {
    lookupLogins?: (logins: string[]) => Map<string, GithubActor | null>;
  } = {},
) {
  const repo = await buildScenario(name);
  try {
    const commits = await collect(logCommits(git, repo.dir, { range: 'HEAD' }, opts));
    const aliases = await aliasesFromCommits(commits);
    const mailmapText = await readFileAtHead(git, repo.dir, '.mailmap', opts);
    const resolution = await resolveIdentities(
      { aliases, mailmap: parseMailmap(mailmapText ?? ''), cached: new Map(), hmac },
      {
        resolveEmails: async (samples) => new Map(samples.map((s) => [s.groupKey, null])),
        lookupLogins: async (logins) => ports.lookupLogins?.(logins) ?? new Map(),
      },
    );
    return { aliases, resolution };
  } finally {
    await repo.dispose();
  }
}

describe('identity resolution on fixture history', () => {
  it('mailmap-noreply: noreply id, mailmap and legacy noreply', async () => {
    const { aliases, resolution } = await resolveScenario('mailmap-noreply', {
      lookupLogins: (logins) =>
        new Map(
          logins.map((l) => [l, { id: 999, login: l, isBot: false, name: null, avatarUrl: null }]),
        ),
    });
    expect(aliases.map((a) => [a.email, a.commitCount])).toEqual([
      ['12345+ada@users.noreply.github.com', 1],
      ['ada@example.com', 1],
      ['ada@users.noreply.github.com', 1],
    ]);
    // The mailmap folds the id-bearing noreply address into ada@example.com; the id wins, so
    // the group is split by id and the plain address joins the account.
    expect(resolution.people.map((p) => p.key)).toEqual(['gh:12345', 'gh:999']);
    const byEmail = new Map(resolution.aliases.map((a) => [a.emailHmac, a]));
    expect(byEmail.get(hmac('ada@example.com'))).toMatchObject({
      personKey: 'gh:12345',
      source: 'mailmap',
    });
    expect(byEmail.get(hmac('ada@users.noreply.github.com'))).toMatchObject({
      personKey: 'gh:999',
      source: 'noreply_legacy',
    });
    expect(JSON.stringify(resolution)).not.toContain('@');
  });

  it('squash-coauthors: co-authors become aliases, the committer is not an extra identity', async () => {
    const { aliases, resolution } = await resolveScenario('squash-coauthors');
    expect(aliases.map((a) => [a.email, a.commitCount])).toEqual([
      ['ada@example.com', 2],
      ['bob@example.com', 1],
      ['cat@example.com', 1],
    ]);
    expect(resolution.people.map((p) => p.displayName).sort()).toEqual([
      'Ada Lovelace',
      'Bob Builder',
      'Cat Coder',
    ]);
    expect(resolution.people.every((p) => p.kind === 'unlinked')).toBe(true);
  });

  it('bots: bot noreply addresses become bots, the human does not', async () => {
    const { resolution } = await resolveScenario('bots');
    const kinds = Object.fromEntries(
      resolution.people.map((p) => [p.login ?? p.displayName, p.kind]),
    );
    expect(kinds).toEqual({
      'Ada Lovelace': 'unlinked',
      'dependabot[bot]': 'bot',
      'github-actions[bot]': 'bot',
    });
  });
});
