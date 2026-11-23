import { describe, expect, test } from 'vitest';
import type { GithubActor } from '../types';
import { hmacEmail } from '../util';
import { aliasesFromCommits } from './aliases';
import { parseMailmap } from './mailmap';
import { resolveIdentities } from './resolve';
import type { IdentityResolution, RawAlias } from './types';

const KEY = 'identity-test-key-identity-test-key';
const hmac = (email: string) => hmacEmail(KEY, email);
const T0 = new Date('2026-01-01T00:00:00Z');
const T1 = new Date('2026-03-01T00:00:00Z');
const T2 = new Date('2026-06-01T00:00:00Z');

let shaCounter = 0;
const nextSha = () => (++shaCounter).toString(16).padStart(40, '0');

/** An alias that authored its sample commit, unless `authoredSampleSha` says otherwise. */
function alias(email: string, o: Partial<RawAlias> = {}): RawAlias {
  const sampleSha = o.sampleSha ?? nextSha();
  const commitCount = o.commitCount ?? 1;
  return {
    email,
    name: 'Ada',
    names: [{ name: o.name ?? 'Ada', count: commitCount }],
    sampleSha,
    authoredSampleSha: sampleSha,
    commitCount,
    firstSeenAt: T0,
    lastSeenAt: T1,
    ...o,
  };
}

const actor = (id: number, login: string, o: Partial<GithubActor> = {}): GithubActor => ({
  id,
  login,
  isBot: false,
  name: null,
  avatarUrl: null,
  ...o,
});

interface Fakes {
  logins?: Record<string, GithubActor | null>;
  /** Keyed by sample sha. */
  commits?: Record<string, GithubActor | null>;
}

function setup(fakes: Fakes = {}) {
  const calls = {
    resolveEmails: [] as { groupKey: string; sampleSha: string }[][],
    lookupLogins: [] as string[][],
  };
  const ports = {
    resolveEmails: async (samples: { groupKey: string; sampleSha: string }[]) => {
      calls.resolveEmails.push(samples);
      const out = new Map<string, GithubActor | null>();
      for (const { groupKey, sampleSha } of samples) {
        if (fakes.commits && sampleSha in fakes.commits) {
          out.set(groupKey, fakes.commits[sampleSha] ?? null);
        }
      }
      return out;
    },
    lookupLogins: async (logins: string[]) => {
      calls.lookupLogins.push(logins);
      const out = new Map<string, GithubActor | null>();
      for (const login of logins) {
        if (fakes.logins && login in fakes.logins) out.set(login, fakes.logins[login] ?? null);
      }
      return out;
    },
  };
  return { calls, ports };
}

function run(
  aliases: RawAlias[],
  o: { mailmap?: string; cached?: Map<string, number | null> } & Fakes = {},
) {
  const { calls, ports } = setup(o);
  const result = resolveIdentities(
    {
      aliases,
      mailmap: parseMailmap(o.mailmap ?? ''),
      cached: o.cached ?? new Map(),
      hmac,
    },
    ports,
  );
  return result.then((resolution) => ({ resolution, calls }));
}

const aliasOf = (r: IdentityResolution, email: string) =>
  r.aliases.find((a) => a.emailHmac === hmac(email));

describe('noreply addresses', () => {
  const NEW = '12345+ada@users.noreply.github.com';

  test('new form keeps the id and verifies the profile through a login lookup', async () => {
    const { resolution, calls } = await run([alias(NEW, { name: 'git ada' })], {
      logins: {
        ada: actor(12345, 'Ada', {
          name: 'Ada Lovelace',
          avatarUrl: 'https://a.test/1',
        }),
      },
    });
    expect(calls.lookupLogins).toEqual([['ada']]);
    expect(calls.resolveEmails).toEqual([]);
    expect(resolution.people).toEqual([
      {
        key: 'gh:12345',
        kind: 'user',
        kindConfirmed: true,
        githubUserId: 12345,
        login: 'Ada',
        displayName: 'Ada Lovelace',
        displayNameFromGithub: true,
        avatarUrl: 'https://a.test/1',
        unlinkedKey: null,
        absorbsUnlinkedKeys: [hmac(NEW)],
      },
    ]);
    expect(resolution.aliases[0]).toMatchObject({ personKey: 'gh:12345', source: 'noreply' });
    expect(resolution.resolutions).toEqual([
      { emailHmac: hmac(NEW), githubUserId: 12345, status: 'resolved', source: 'noreply' },
    ]);
  });

  test.each([
    ['an account with another id', actor(999, 'ada')],
    ['no account', null],
  ])('new form keeps the id but leaves the profile empty for %s', async (_label, found) => {
    const { resolution } = await run([alias(NEW, { name: 'Ada Lovelace' })], {
      logins: { ada: found },
    });
    expect(resolution.people).toEqual([
      {
        key: 'gh:12345',
        kind: 'user',
        kindConfirmed: false,
        githubUserId: 12345,
        login: null,
        displayName: 'Ada Lovelace',
        displayNameFromGithub: false,
        avatarUrl: null,
        unlinkedKey: null,
        absorbsUnlinkedKeys: [hmac(NEW)],
      },
    ]);
    expect(resolution.resolutions).toEqual([
      { emailHmac: hmac(NEW), githubUserId: null, status: 'not_found', source: 'noreply' },
    ]);
  });

  test('a login missing from the port result leaves the email unchecked', async () => {
    const { resolution } = await run([alias(NEW)]);
    expect(resolution.resolutions).toEqual([]);
    expect(resolution.people[0]).toMatchObject({ githubUserId: 12345, login: null });
  });

  test('a cached verification skips the lookup', async () => {
    const { resolution, calls } = await run([alias(NEW)], {
      cached: new Map([[hmac(NEW), 12345]]),
    });
    expect(calls.lookupLogins).toEqual([]);
    expect(resolution.people[0]?.githubUserId).toBe(12345);
    expect(resolution.resolutions).toEqual([]);
  });

  test('new and legacy addresses of one login share a lookup', async () => {
    const { calls } = await run([alias(NEW), alias('Ada@users.noreply.github.com')]);
    expect(calls.lookupLogins).toEqual([['ada']]);
  });

  test('bot noreply addresses are bots without any profile', async () => {
    const { resolution } = await run([
      alias('49699333+some-app[bot]@users.noreply.github.com', { name: 'Some App' }),
    ]);
    expect(resolution.people[0]).toMatchObject({
      kind: 'bot',
      githubUserId: 49699333,
      login: null,
    });
  });

  test('legacy form looks up the login and records the resolution', async () => {
    const { resolution, calls } = await run([alias('ada@users.noreply.github.com')], {
      logins: { ada: actor(777, 'Ada', { name: 'Ada Lovelace', avatarUrl: 'https://a.test/1' }) },
    });
    expect(calls.lookupLogins).toEqual([['ada']]);
    expect(calls.resolveEmails).toEqual([]);
    expect(resolution.people[0]).toMatchObject({
      key: 'gh:777',
      kind: 'user',
      kindConfirmed: true,
      login: 'Ada',
      displayName: 'Ada Lovelace',
      displayNameFromGithub: true,
      avatarUrl: 'https://a.test/1',
    });
    expect(resolution.aliases[0]?.source).toBe('noreply_legacy');
    expect(resolution.resolutions).toEqual([
      {
        emailHmac: hmac('ada@users.noreply.github.com'),
        githubUserId: 777,
        status: 'resolved',
        source: 'noreply_legacy',
      },
    ]);
  });

  test('legacy form with an unknown login becomes unlinked and is cached as not found', async () => {
    const { resolution, calls } = await run([alias('ghost@users.noreply.github.com')], {
      logins: { ghost: null },
    });
    expect(calls.resolveEmails).toEqual([]);
    expect(resolution.people[0]).toMatchObject({ kind: 'unlinked', githubUserId: null });
    expect(resolution.resolutions).toEqual([
      {
        emailHmac: hmac('ghost@users.noreply.github.com'),
        githubUserId: null,
        status: 'not_found',
        source: 'noreply_legacy',
      },
    ]);
  });

  test('a legacy login missing from the port result is left unchecked, then tried by commit', async () => {
    const { resolution, calls } = await run([alias('ghost@users.noreply.github.com')]);
    expect(calls.resolveEmails).toHaveLength(1);
    expect(resolution.resolutions).toEqual([]);
    expect(resolution.people[0]?.kind).toBe('unlinked');
    expect(resolution.aliases[0]?.source).toBe('unresolved');
  });

  test('new noreply id beats a cached resolution for the same email', async () => {
    const email = '5+ada@users.noreply.github.com';
    const { resolution } = await run([alias(email)], { cached: new Map([[hmac(email), 99]]) });
    expect(resolution.people[0]?.githubUserId).toBe(5);
  });
});

describe('cache', () => {
  test('a cached id is reused without any GitHub call', async () => {
    const email = 'ada@example.com';
    const { resolution, calls } = await run([alias(email)], {
      cached: new Map([[hmac(email), 42]]),
    });
    expect(calls.resolveEmails).toEqual([]);
    expect(calls.lookupLogins).toEqual([]);
    expect(resolution.people[0]).toMatchObject({ key: 'gh:42', githubUserId: 42, login: null });
    expect(resolution.aliases[0]?.source).toBe('email_cache');
    expect(resolution.resolutions).toEqual([]);
  });

  test('a cached not-found is not queried again and falls back to unlinked', async () => {
    const email = 'ada@example.com';
    const { resolution, calls } = await run([alias(email)], {
      cached: new Map([[hmac(email), null]]),
    });
    expect(calls.resolveEmails).toEqual([]);
    expect(resolution.people[0]?.kind).toBe('unlinked');
    expect(resolution.aliases[0]?.source).toBe('unresolved');
    expect(resolution.resolutions).toEqual([]);
  });

  test('a cached legacy noreply email skips the login lookup', async () => {
    const email = 'ada@users.noreply.github.com';
    const { calls, resolution } = await run([alias(email)], {
      cached: new Map([[hmac(email), 8]]),
    });
    expect(calls.lookupLogins).toEqual([]);
    expect(resolution.people[0]?.githubUserId).toBe(8);
  });
});

describe('GitHub commit lookup', () => {
  test('resolves a group through its sample commit', async () => {
    const a = alias('ada@example.com');
    const { resolution, calls } = await run([a], {
      commits: { [a.sampleSha]: actor(31, 'ada', { name: 'Ada Lovelace' }) },
    });
    expect(calls.resolveEmails).toEqual([
      [{ groupKey: hmac('ada@example.com'), sampleSha: a.sampleSha }],
    ]);
    expect(resolution.people[0]).toMatchObject({
      key: 'gh:31',
      login: 'ada',
      kindConfirmed: true,
      displayName: 'Ada Lovelace',
    });
    expect(resolution.aliases[0]?.source).toBe('api');
    expect(resolution.resolutions).toEqual([
      { emailHmac: hmac('ada@example.com'), githubUserId: 31, status: 'resolved', source: 'api' },
    ]);
  });

  test('display name falls back to the login when the account has no name', async () => {
    const a = alias('ada@example.com', { name: 'git ada' });
    const { resolution } = await run([a], { commits: { [a.sampleSha]: actor(31, 'ada') } });
    expect(resolution.people[0]).toMatchObject({ displayName: 'ada', displayNameFromGithub: true });
  });

  test('an explicit null becomes unlinked and is cached as not found', async () => {
    const a = alias('ada@example.com');
    const { resolution } = await run([a], { commits: { [a.sampleSha]: null } });
    expect(resolution.people[0]?.kind).toBe('unlinked');
    expect(resolution.resolutions).toEqual([
      {
        emailHmac: hmac('ada@example.com'),
        githubUserId: null,
        status: 'not_found',
        source: 'api',
      },
    ]);
  });

  test('a key missing from the port result leaves the email unchecked: no cache row', async () => {
    const a = alias('ada@example.com');
    const b = alias('bob@example.com');
    const { resolution } = await run([a, b], { commits: { [a.sampleSha]: null } });
    expect(resolution.people.map((p) => p.kind)).toEqual(['unlinked', 'unlinked']);
    expect(resolution.resolutions.map((r) => r.emailHmac)).toEqual([hmac('ada@example.com')]);
    expect(aliasOf(resolution, 'bob@example.com')?.source).toBe('unresolved');
  });

  test('one lookup per group, using the most recent commit among the group emails', async () => {
    const older = alias('old@example.com', { lastSeenAt: T1 });
    const newest = alias('new@example.com', { lastSeenAt: T2 });
    const { calls, resolution } = await run([older, newest], {
      mailmap: 'Ada <new@example.com> <old@example.com>',
      commits: { [newest.sampleSha]: actor(9, 'ada') },
    });
    expect(calls.resolveEmails).toHaveLength(1);
    expect(calls.resolveEmails[0]).toEqual([
      { groupKey: hmac('new@example.com'), sampleSha: newest.sampleSha },
    ]);
    // The other email joins the resolved account through the mailmap group.
    expect(resolution.people).toHaveLength(1);
    expect(aliasOf(resolution, 'old@example.com')).toMatchObject({
      personKey: 'gh:9',
      source: 'mailmap',
    });
    expect(aliasOf(resolution, 'new@example.com')?.source).toBe('api');
    expect(resolution.resolutions).toHaveLength(1);
  });

  test('a group that already has an account is not looked up', async () => {
    const { calls } = await run(
      [alias('3+ada@users.noreply.github.com'), alias('ada@example.com')],
      { mailmap: 'Ada <3+ada@users.noreply.github.com> <ada@example.com>' },
    );
    expect(calls.resolveEmails).toEqual([]);
  });

  test('batches: at most 50 groups per resolveEmails call, cached groups excluded', async () => {
    const aliases = Array.from({ length: 130 }, (_, i) => alias(`user${i}@example.com`));
    const cached = new Map(aliases.slice(0, 10).map((a) => [hmac(a.email), null] as const));
    const { calls } = await run(aliases, { cached });
    expect(calls.resolveEmails.map((batch) => batch.length)).toEqual([50, 50, 20]);
    const queried = new Set(calls.resolveEmails.flat().map((s) => s.sampleSha));
    for (const a of aliases.slice(0, 10)) expect(queried.has(a.sampleSha)).toBe(false);
  });

  test('batches legacy login lookups at 50 and de-duplicates logins', async () => {
    const aliases = Array.from({ length: 51 }, (_, i) =>
      alias(`login${String(i).padStart(2, '0')}@users.noreply.github.com`),
    );
    const logins = Object.fromEntries(aliases.map((a) => [a.email.split('@')[0] as string, null]));
    const { calls } = await run(aliases, { logins });
    expect(calls.lookupLogins.map((batch) => batch.length)).toEqual([50, 1]);
    expect(calls.resolveEmails).toEqual([]);
  });
});

describe('unlinked people', () => {
  test('unlinked person: display name is the most frequent git name, keyed by the email hmac', async () => {
    const { resolution } = await run([
      alias('ada@example.com', { name: 'Ada L', commitCount: 3 }),
      alias('ada@example.com', { name: 'A. Lovelace', commitCount: 1 }),
    ]);
    expect(resolution.people).toEqual([
      {
        key: `unlinked:${hmac('ada@example.com')}`,
        kind: 'unlinked',
        kindConfirmed: false,
        githubUserId: null,
        login: null,
        displayName: 'Ada L',
        displayNameFromGithub: false,
        avatarUrl: null,
        unlinkedKey: hmac('ada@example.com'),
        absorbsUnlinkedKeys: [],
      },
    ]);
    expect(resolution.aliases).toHaveLength(1);
    expect(resolution.aliases[0]).toMatchObject({
      commitCount: 4,
      displayName: 'Ada L',
      source: 'unresolved',
    });
  });

  test('the same email in two repositories gives the same unlinked key', async () => {
    const first = await run([alias('ada@example.com')]);
    const second = await run([alias('ADA@example.com', { name: 'Other Name' })]);
    expect(first.resolution.people[0]?.unlinkedKey).toBe(second.resolution.people[0]?.unlinkedKey);
    expect(first.resolution.people[0]?.key).toBe(second.resolution.people[0]?.key);
  });

  test('mailmap-joined emails form one unlinked person keyed by the canonical email', async () => {
    const { resolution } = await run(
      [alias('old@example.com', { commitCount: 2 }), alias('ada@example.com', { commitCount: 5 })],
      { mailmap: 'Ada <ada@example.com> <old@example.com>' },
    );
    expect(resolution.people).toHaveLength(1);
    expect(resolution.people[0]?.unlinkedKey).toBe(hmac('ada@example.com'));
    expect(resolution.aliases.map((a) => [a.groupKey, a.source])).toEqual([
      [hmac('ada@example.com'), 'mailmap'],
      [hmac('ada@example.com'), 'mailmap'],
    ]);
  });

  test('a lone email remapped to a canonical email that is not in history is a mailmap alias', async () => {
    const { resolution } = await run([alias('old@example.com')], {
      mailmap: 'Ada <ada@example.com> <old@example.com>',
    });
    expect(resolution.aliases[0]).toMatchObject({
      groupKey: hmac('ada@example.com'),
      emailHmac: hmac('old@example.com'),
      source: 'mailmap',
    });
  });

  test('emails differing only by case are one alias', async () => {
    const { resolution } = await run([
      alias('Ada@Example.com', { commitCount: 2 }),
      alias('ada@example.COM', { commitCount: 3 }),
    ]);
    expect(resolution.aliases).toHaveLength(1);
    expect(resolution.aliases[0]?.commitCount).toBe(5);
  });

  test('mailmap lookup is case-insensitive', async () => {
    const { resolution } = await run([alias('OLD@Example.com'), alias('ada@example.com')], {
      mailmap: 'Ada <Ada@EXAMPLE.com> <old@example.com>',
    });
    expect(resolution.people).toHaveLength(1);
  });
});

describe('conflicts between mailmap and GitHub ids', () => {
  const mailmap = [
    'Ada <ada@example.com> <1+ada@users.noreply.github.com>',
    'Ada <ada@example.com> <2+ada-work@users.noreply.github.com>',
  ].join('\n');

  test('a group with emails resolving to two ids is split by id; unresolved emails join the id with most commits', async () => {
    const { resolution, calls } = await run(
      [
        alias('1+ada@users.noreply.github.com', { commitCount: 3 }),
        alias('2+ada-work@users.noreply.github.com', { commitCount: 10 }),
        alias('ada@example.com', { commitCount: 4 }),
      ],
      { mailmap },
    );
    expect(resolution.people.map((p) => p.key)).toEqual(['gh:1', 'gh:2']);
    expect(aliasOf(resolution, '1+ada@users.noreply.github.com')?.personKey).toBe('gh:1');
    expect(aliasOf(resolution, '2+ada-work@users.noreply.github.com')?.personKey).toBe('gh:2');
    expect(aliasOf(resolution, 'ada@example.com')).toMatchObject({
      personKey: 'gh:2',
      source: 'mailmap',
    });
    expect(calls.resolveEmails).toEqual([]);
  });

  test('equal commit counts go to the smallest id', async () => {
    const { resolution } = await run(
      [
        alias('1+ada@users.noreply.github.com', { commitCount: 5 }),
        alias('2+ada-work@users.noreply.github.com', { commitCount: 5 }),
        alias('ada@example.com'),
      ],
      { mailmap },
    );
    expect(aliasOf(resolution, 'ada@example.com')?.personKey).toBe('gh:1');
  });

  test('an id wins over the mailmap: the mailmap cannot move an email to another account', async () => {
    const { resolution } = await run(
      [alias('1+ada@users.noreply.github.com'), alias('7+someone@users.noreply.github.com')],
      { mailmap: 'Ada <7+someone@users.noreply.github.com> <1+ada@users.noreply.github.com>' },
    );
    expect(resolution.people.map((p) => p.key)).toEqual(['gh:1', 'gh:7']);
  });

  test('emails of different groups that resolve to the same id are one person', async () => {
    const a = alias('home@example.com');
    const b = alias('work@example.org');
    const { resolution } = await run([a, b], {
      commits: { [a.sampleSha]: actor(5, 'ada'), [b.sampleSha]: actor(5, 'ada') },
    });
    expect(resolution.people).toHaveLength(1);
    expect(resolution.aliases.map((x) => x.personKey)).toEqual(['gh:5', 'gh:5']);
  });

  test('cached not-found emails in a group with an account join that account', async () => {
    const stale = 'stale@example.com';
    const { resolution } = await run([alias('4+ada@users.noreply.github.com'), alias(stale)], {
      mailmap: `Ada <4+ada@users.noreply.github.com> <${stale}>`,
      cached: new Map([[hmac(stale), null]]),
    });
    expect(aliasOf(resolution, stale)).toMatchObject({ personKey: 'gh:4', source: 'mailmap' });
  });
});

describe('bots', () => {
  test('GitHub actor typename Bot', async () => {
    const a = alias('app@example.com', { name: 'Some App' });
    const { resolution } = await run([a], {
      commits: { [a.sampleSha]: actor(50, 'some-app', { isBot: true }) },
    });
    expect(resolution.people[0]).toMatchObject({
      kind: 'bot',
      githubUserId: 50,
      unlinkedKey: null,
    });
  });

  test('[bot] login suffix from a noreply address, whatever the git name', async () => {
    const { resolution } = await run([
      alias('49699333+dependabot[bot]@users.noreply.github.com', { name: 'Some Human Name' }),
    ]);
    expect(resolution.people[0]).toMatchObject({
      kind: 'bot',
      kindConfirmed: false,
      githubUserId: 49699333,
      login: null,
    });
  });

  test('an actor of type Bot is a confirmed bot kind', async () => {
    const email = '50+some-app[bot]@users.noreply.github.com';
    const { resolution } = await run([alias(email)], {
      logins: { 'some-app[bot]': actor(50, 'some-app[bot]', { isBot: true }) },
    });
    expect(resolution.people[0]).toMatchObject({
      kind: 'bot',
      kindConfirmed: true,
      login: 'some-app[bot]',
    });
  });

  test('bot status uses true per-name commit counts', async () => {
    const a = alias('ci@example.com', {
      name: 'Human',
      names: [
        { name: 'Human', count: 2 },
        { name: 'renovate', count: 3 },
      ],
      commitCount: 5,
    });
    const { resolution } = await run([a]);
    expect(resolution.people[0]).toMatchObject({ kind: 'bot', displayName: 'renovate' });
  });

  test.each([
    'dependabot',
    'dependabot-preview',
    'renovate',
    'renovate-bot',
    'github-actions',
    'pre-commit-ci',
    'allcontributors',
    'all-contributors',
    'semantic-release-bot',
    'codecov',
    'codecov-commenter',
  ])('known name %s (unlinked, by git name)', async (name) => {
    const { resolution } = await run([alias(`${name}@example.com`, { name })]);
    expect(resolution.people[0]?.kind).toBe('bot');
    expect(resolution.people[0]?.unlinkedKey).not.toBeNull();
  });

  test('known login of a linked person', async () => {
    const a = alias('x@example.com', { name: 'Some Name' });
    const { resolution } = await run([a], {
      commits: { [a.sampleSha]: actor(60, 'Renovate') },
    });
    expect(resolution.people[0]?.kind).toBe('bot');
  });

  test.each(['bot', 'ci-bot', 'Deploy-Bot', 'release[bot]'])(
    'unlinked git name pattern %s',
    async (name) => {
      const { resolution } = await run([alias('x@example.com', { name })]);
      expect(resolution.people[0]?.kind).toBe('bot');
    },
  );

  test('humans stay users or unlinked', async () => {
    const a = alias('ada@example.com', { name: 'Ada Lovelace' });
    const b = alias('bob@example.com', { name: 'Robot Bob' });
    const { resolution } = await run([a, b], { commits: { [a.sampleSha]: actor(1, 'ada') } });
    expect(resolution.people.map((p) => p.kind).sort()).toEqual(['unlinked', 'user']);
  });
});

describe('login claims', () => {
  test('a login claimed by two accounts is kept by neither', async () => {
    const { resolution } = await run(
      [alias('1+one@users.noreply.github.com'), alias('2+two@users.noreply.github.com')],
      { logins: { one: actor(1, 'Shared'), two: actor(2, 'shared') } },
    );
    expect(resolution.people.map((p) => [p.key, p.login])).toEqual([
      ['gh:1', null],
      ['gh:2', null],
    ]);
  });
});

describe('co-author attribution', () => {
  /** A realistic port: the account behind a sample sha is always the git author of that commit. */
  const authorOf = (shaToAuthor: Record<string, GithubActor>) => ({
    commits: shaToAuthor as Record<string, GithubActor | null>,
  });

  test('a co-author-only email is not attributed to the commit author and is not cached', async () => {
    const commit = nextSha();
    const ada = alias('ada@example.com', { sampleSha: commit, authoredSampleSha: commit });
    const bob = alias('bob@example.com', { sampleSha: commit, authoredSampleSha: null });
    const { resolution, calls } = await run([ada, bob], authorOf({ [commit]: actor(1, 'ada') }));

    expect(calls.resolveEmails).toEqual([
      [{ groupKey: hmac('ada@example.com'), sampleSha: commit }],
    ]);
    expect(resolution.people.map((p) => p.key).sort()).toEqual([
      'gh:1',
      `unlinked:${hmac('bob@example.com')}`,
    ]);
    expect(aliasOf(resolution, 'bob@example.com')).toMatchObject({
      source: 'unresolved',
      sampleCommitSha: commit,
    });
    expect(resolution.resolutions.map((r) => r.emailHmac)).toEqual([hmac('ada@example.com')]);
  });

  test('a co-author-only email is linked by noreply, cache or mailmap evidence', async () => {
    const commit = nextSha();
    const coOnly = (email: string) => alias(email, { sampleSha: commit, authoredSampleSha: null });
    const { resolution, calls } = await run(
      [
        coOnly('9+bob@users.noreply.github.com'),
        coOnly('cached@example.com'),
        coOnly('alias@example.com'),
        alias('ada@example.com', { sampleSha: commit, authoredSampleSha: commit }),
      ],
      {
        mailmap: 'Ada <ada@example.com> <alias@example.com>',
        cached: new Map([[hmac('cached@example.com'), 4]]),
        ...authorOf({ [commit]: actor(1, 'ada') }),
      },
    );
    expect(calls.resolveEmails).toHaveLength(1);
    expect(aliasOf(resolution, 'alias@example.com')).toMatchObject({
      personKey: 'gh:1',
      source: 'mailmap',
    });
    expect(aliasOf(resolution, '9+bob@users.noreply.github.com')?.personKey).toBe('gh:9');
    expect(aliasOf(resolution, 'cached@example.com')?.personKey).toBe('gh:4');
  });

  test('a group made only of co-author-only emails is never looked up', async () => {
    const { calls, resolution } = await run([
      alias('bob@example.com', { authoredSampleSha: null }),
    ]);
    expect(calls.resolveEmails).toEqual([]);
    expect(resolution.resolutions).toEqual([]);
    expect(resolution.people[0]?.kind).toBe('unlinked');
  });

  test('end to end from commits: only the real author is resolved', async () => {
    const commits = [
      {
        sha: nextSha(),
        parents: [],
        authorName: 'Ada',
        authorEmail: 'ada@example.com',
        authoredAt: T1,
        committerName: 'Ada',
        committerEmail: 'ada@example.com',
        committedAt: T1,
        subject: 'feat: x',
        coAuthorTrailers: ['Bob <bob@example.com>'],
        files: [],
      },
    ];
    const aliases = await aliasesFromCommits(commits);
    const sha = commits[0]?.sha as string;
    const { resolution } = await run(aliases, authorOf({ [sha]: actor(1, 'ada') }));
    expect(resolution.people.map((p) => p.kind).sort()).toEqual(['unlinked', 'user']);
    expect(aliasOf(resolution, 'bob@example.com')?.source).toBe('unresolved');
  });
});

describe('git names', () => {
  test('email-shaped names never reach the output', async () => {
    const { resolution } = await run([
      alias('a@example.com', { name: 'ada@example.com' }),
      alias('b@example.com', { name: 'Bob <bob@example.com>' }),
      alias('c@example.com', { name: '<c@example.com>' }),
      alias('d@example.com', {
        name: 'x',
        names: [{ name: 'Dee d@example.com', count: 1 }],
      }),
    ]);
    expect(JSON.stringify(resolution)).not.toContain('@');
    const names = Object.fromEntries(resolution.aliases.map((a) => [a.emailHmac, a.displayName]));
    expect(names[hmac('a@example.com')]).toBe('ada');
    expect(names[hmac('b@example.com')]).toBe('Bob');
    expect(names[hmac('c@example.com')]).toBe('');
    expect(
      resolution.people.find((p) => p.unlinkedKey === hmac('c@example.com'))?.displayName,
    ).toBe('Unknown');
  });

  test('a person takes the name with the most commits in total across aliases', async () => {
    const { resolution } = await run(
      [
        alias('a@example.com', {
          names: [
            { name: 'X', count: 3 },
            { name: 'Y', count: 2 },
          ],
          commitCount: 5,
        }),
        alias('b@example.com', { names: [{ name: 'Y', count: 2 }], commitCount: 2 }),
      ],
      { mailmap: 'P <a@example.com> <b@example.com>' },
    );
    expect(resolution.people).toHaveLength(1);
    expect(resolution.people[0]?.displayName).toBe('Y');
  });
});

describe('output contract', () => {
  const input = () => [
    alias('1+ada@users.noreply.github.com', { name: 'Ada Lovelace', commitCount: 4 }),
    alias('ada@example.com', { name: 'Ada', commitCount: 2, lastSeenAt: T2 }),
    alias('old@example.com', { name: 'A', commitCount: 1 }),
    alias('legacy@users.noreply.github.com', { name: 'Leg' }),
    alias('dependabot@example.com', { name: 'dependabot[bot]' }),
    alias('solo@example.com', { name: 'Solo' }),
    alias('cached@example.com', { name: 'Cached' }),
  ];
  const fakes = (aliases: RawAlias[]) => ({
    mailmap: 'Ada <ada@example.com> <old@example.com>',
    cached: new Map([[hmac('cached@example.com'), 12]]),
    logins: { legacy: actor(70, 'legacy') },
    commits: Object.fromEntries(
      aliases
        .filter((a) => a.email === 'solo@example.com')
        .map((a) => [a.sampleSha, actor(80, 'solo')]),
    ),
  });

  test('contains no raw emails', async () => {
    const aliases = input();
    const { resolution } = await run(aliases, fakes(aliases));
    const text = JSON.stringify(resolution);
    expect(text).not.toContain('@');
    expect(text.length).toBeGreaterThan(100);
  });

  test('the same aliases in any order give identical output', async () => {
    const aliases = input();
    const f = fakes(aliases);
    const expected = JSON.stringify((await run(aliases, f)).resolution);
    let seed = 42;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 2 ** 32;
      return seed / 2 ** 32;
    };
    for (let round = 0; round < 25; round++) {
      const shuffled = [...aliases]
        .map((a) => ({ a, k: random() }))
        .sort((x, y) => x.k - y.k)
        .map(({ a }) => a);
      const actual = JSON.stringify((await run(shuffled, f)).resolution);
      expect(actual).toBe(expected);
    }
  });

  test('empty input resolves to nothing and calls no port', async () => {
    const { resolution, calls } = await run([]);
    expect(resolution).toEqual({ people: [], aliases: [], resolutions: [] });
    expect(calls.resolveEmails).toEqual([]);
    expect(calls.lookupLogins).toEqual([]);
  });
});

describe('absorbed unlinked keys', () => {
  test('a linked person lists every email and group key it now owns, sorted and unique', async () => {
    const home = alias('home@example.com');
    const work = alias('work@example.org');
    const { resolution } = await run([home, work], {
      mailmap: 'Ada <home@example.com> <work@example.org>',
      commits: { [home.sampleSha]: actor(5, 'ada'), [work.sampleSha]: actor(5, 'ada') },
    });
    expect(resolution.people).toHaveLength(1);
    expect(resolution.people[0]?.absorbsUnlinkedKeys).toEqual(
      [hmac('home@example.com'), hmac('work@example.org')].sort(),
    );
  });

  test('a person found only through the cache still absorbs the key it had as unlinked', async () => {
    const { resolution, calls } = await run([alias('zed@example.com')], {
      cached: new Map([[hmac('zed@example.com'), 77]]),
    });
    expect(calls.resolveEmails).toEqual([]);
    expect(resolution.people[0]).toMatchObject({
      key: 'gh:77',
      absorbsUnlinkedKeys: [hmac('zed@example.com')],
    });
  });

  test('unlinked people and bots absorb nothing', async () => {
    const { resolution } = await run([alias('ada@example.com'), alias('bot@example.org')]);
    expect(resolution.people.every((p) => p.absorbsUnlinkedKeys.length === 0)).toBe(true);
  });

  test('a group split by account gives its group key to the winner only', async () => {
    const mailmap = [
      'Ada <ada@example.com> <1+ada@users.noreply.github.com>',
      'Ada <ada@example.com> <2+ada-work@users.noreply.github.com>',
    ].join('\n');
    const { resolution } = await run(
      [
        alias('1+ada@users.noreply.github.com', { commitCount: 3 }),
        alias('2+ada-work@users.noreply.github.com', { commitCount: 10 }),
        alias('ada@example.com', { commitCount: 4 }),
      ],
      { mailmap },
    );
    const keys = (id: number) =>
      resolution.people.find((p) => p.key === `gh:${id}`)?.absorbsUnlinkedKeys ?? [];
    expect(keys(2)).toContain(hmac('ada@example.com'));
    expect(keys(1)).not.toContain(hmac('ada@example.com'));
  });
});
