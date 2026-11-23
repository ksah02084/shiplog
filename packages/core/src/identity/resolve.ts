import type { GithubActor } from '../types';
import { batched, getOrCreate } from '../util';
import { isBot } from './bots';
import { displayNameFor, mostFrequentName } from './display-name';
import { type Noreply, parseNoreply } from './email';
import { buildGroups, type IdentityGroup } from './groups';
import type { Mailmap } from './mailmap';
import type {
  AliasDraft,
  AliasSource,
  IdentityPorts,
  IdentityResolution,
  PersonDraft,
  RawAlias,
  ResolutionDraft,
} from './types';

/** GitHub lookups are sent in batches of this many items (ARCHITECTURE §7). */
const LOOKUP_BATCH_SIZE = 50;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Evidence collected for one email while resolving. */
interface AliasState {
  alias: RawAlias;
  emailHmac: string;
  noreply: Noreply | null;
  /** GitHub user id found for this email itself. */
  id: number | null;
  source: AliasSource;
  /** Profile of the account, present only when the GitHub API confirmed it this run. */
  actor: GithubActor | null;
  /** Cache or a lookup already answered for this email (including "not found"). */
  isChecked: boolean;
}

interface GroupState {
  group: IdentityGroup;
  groupKey: string;
  states: AliasState[];
}

interface ResolveContext {
  /** `email_resolutions` that have not expired: email HMAC to user id, `null` = not found. */
  cached: ReadonlyMap<string, number | null>;
  hmac: (email: string) => string;
}

/**
 * Turns raw commit identities into people, aliases and cache entries (METRICS §2.2-§2.3).
 * Pure apart from the injected GitHub ports; the result is independent of input order and
 * contains no raw emails.
 */
export async function resolveIdentities(
  input: {
    aliases: RawAlias[];
    mailmap: Mailmap;
    cached: Map<string, number | null>;
    hmac: (email: string) => string;
  },
  ports: IdentityPorts,
): Promise<IdentityResolution> {
  const groups = buildGroups(input.aliases, input.mailmap);
  return resolveGroups(groups, { cached: input.cached, hmac: input.hmac }, ports);
}

/**
 * Resolves identity groups in order of evidence strength: noreply id, cache, then GitHub
 * lookups (noreply logins, and one commit lookup per group that still has no account).
 * Groups are split by GitHub user id; emails without an id join the id with the most commits
 * in their group, and a group without any id becomes an unlinked person.
 */
export async function resolveGroups(
  groups: readonly IdentityGroup[],
  ctx: ResolveContext,
  ports: IdentityPorts,
): Promise<IdentityResolution> {
  const resolutions: ResolutionDraft[] = [];
  const groupStates = groups.map((group) => collectLocalEvidence(group, ctx));
  await lookupNoreplyLogins(groupStates, ports, resolutions);
  await lookupGroupSamples(groupStates, ports, resolutions);

  const people = new Map<string, { draft: PersonDraft; states: AliasState[] }>();
  const absorbed = new Map<string, Set<string>>();
  const aliases: AliasDraft[] = [];
  for (const groupState of groupStates) {
    const winner = winningId(groupState.states);
    for (const state of groupState.states) {
      const target = assignPerson(groupState, state, winner);
      const entry = people.get(target.draft.key) ?? { draft: target.draft, states: [] };
      entry.states.push(state);
      people.set(target.draft.key, entry);
      if (target.draft.githubUserId !== null) {
        const keys = getOrCreate(absorbed, target.draft.key, () => new Set<string>());
        keys.add(state.emailHmac);
        // The group was one unlinked person before; only the account that won it inherits that.
        if (state.id === null || state.id === winner) keys.add(groupState.groupKey);
      }
      aliases.push(toAliasDraft(groupState, state, target.draft.key, target.source));
    }
  }

  const drafts = [...people.values()].map(({ draft, states }) => ({
    ...finishPerson(draft, states),
    absorbsUnlinkedKeys: [...(absorbed.get(draft.key) ?? [])].sort(byText),
  }));
  return {
    people: dropContestedLogins(drafts).sort((a, b) => byText(a.key, b.key)),
    aliases: aliases.sort((a, b) => byText(a.emailHmac, b.emailHmac)),
    resolutions: resolutions.sort((a, b) => byText(a.emailHmac, b.emailHmac)),
  };
}

function collectLocalEvidence(group: IdentityGroup, ctx: ResolveContext): GroupState {
  const groupKey = ctx.hmac(group.canonicalEmail);
  const states = group.aliases.map((alias): AliasState => {
    const emailHmac = ctx.hmac(alias.email);
    const noreply = parseNoreply(alias.email);
    const base: AliasState = {
      alias,
      emailHmac,
      noreply,
      id: null,
      source: 'unresolved',
      actor: null,
      isChecked: false,
    };
    // A cache entry for a noreply id only records that its profile was already verified.
    if (noreply?.kind === 'new') {
      return { ...base, id: noreply.id, source: 'noreply', isChecked: ctx.cached.has(emailHmac) };
    }
    if (ctx.cached.has(emailHmac)) {
      const id = ctx.cached.get(emailHmac) ?? null;
      return { ...base, id, source: id === null ? 'unresolved' : 'email_cache', isChecked: true };
    }
    return base;
  });
  return { group, groupKey, states };
}

// Noreply addresses: a legacy login is resolved to an account, and the account behind a
// `<id>+<login>` address is verified (the id must match) to fill in login, name and avatar.
async function lookupNoreplyLogins(
  groupStates: readonly GroupState[],
  ports: IdentityPorts,
  resolutions: ResolutionDraft[],
): Promise<void> {
  const pending = new Map<string, AliasState[]>();
  for (const { states } of groupStates) {
    for (const state of states) {
      if (state.isChecked || state.noreply === null) continue;
      const login = state.noreply.login.toLowerCase();
      getOrCreate(pending, login, () => []).push(state);
    }
  }

  for await (const logins of batched([...pending.keys()].sort(byText), LOOKUP_BATCH_SIZE)) {
    const found = await ports.lookupLogins(logins);
    for (const login of logins) {
      if (!found.has(login)) continue;
      const actor = found.get(login) ?? null;
      for (const state of pending.get(login) ?? []) {
        resolutions.push(applyNoreplyLookup(state, actor));
      }
    }
  }
}

function applyNoreplyLookup(state: AliasState, actor: GithubActor | null): ResolutionDraft {
  state.isChecked = true;
  if (state.noreply?.kind === 'new') {
    const verified = actor !== null && actor.id === state.id;
    if (verified) state.actor = actor;
    return toResolution(state.emailHmac, verified ? actor : null, 'noreply');
  }
  if (actor) applyActor(state, actor, 'noreply_legacy');
  return toResolution(state.emailHmac, actor, 'noreply_legacy');
}

// One lookup per group with no account yet. Only an email that authored a commit can be
// identified through it (the account is the commit's author), never a co-author-only one.
async function lookupGroupSamples(
  groupStates: readonly GroupState[],
  ports: IdentityPorts,
  resolutions: ResolutionDraft[],
): Promise<void> {
  const samples = new Map<string, AliasState>();
  for (const { groupKey, states } of groupStates) {
    if (states.some((state) => state.id !== null)) continue;
    const sample = states
      .filter((state) => !state.isChecked && state.alias.authoredSampleSha !== null)
      .sort(
        (a, b) =>
          b.alias.lastSeenAt.getTime() - a.alias.lastSeenAt.getTime() ||
          byText(a.alias.email, b.alias.email),
      )[0];
    if (sample) samples.set(groupKey, sample);
  }

  const requests = [...samples].map(([groupKey, state]) => ({
    groupKey,
    sampleSha: state.alias.authoredSampleSha as string,
  }));
  requests.sort((a, b) => byText(a.groupKey, b.groupKey));
  for await (const batch of batched(requests, LOOKUP_BATCH_SIZE)) {
    const found = await ports.resolveEmails(batch);
    for (const { groupKey } of batch) {
      if (!found.has(groupKey)) continue;
      const state = samples.get(groupKey) as AliasState;
      const actor = found.get(groupKey) ?? null;
      state.isChecked = true;
      if (actor) applyActor(state, actor, 'api');
      resolutions.push(toResolution(state.emailHmac, actor, 'api'));
    }
  }
}

function applyActor(state: AliasState, actor: GithubActor, source: AliasSource): void {
  state.id = actor.id;
  state.source = source;
  state.actor = actor;
}

function toResolution(
  emailHmac: string,
  actor: GithubActor | null,
  source: AliasSource,
): ResolutionDraft {
  return {
    emailHmac,
    githubUserId: actor?.id ?? null,
    status: actor ? 'resolved' : 'not_found',
    source,
  };
}

// METRICS §2.2 conflicts: unresolved emails join the id with the most commits in the group.
function winningId(states: readonly AliasState[]): number | null {
  const commits = new Map<number, number>();
  for (const { id, alias } of states) {
    if (id !== null) commits.set(id, (commits.get(id) ?? 0) + alias.commitCount);
  }
  let winner: number | null = null;
  let best = -1;
  for (const [id, count] of commits) {
    if (count > best || (count === best && winner !== null && id < winner)) {
      winner = id;
      best = count;
    }
  }
  return winner;
}

function assignPerson(
  { group, groupKey, states }: GroupState,
  state: AliasState,
  winner: number | null,
): { draft: PersonDraft; source: AliasSource } {
  const id = state.id ?? winner;
  if (id !== null) {
    return {
      draft: newDraft(`gh:${id}`, 'user', id, null),
      source: state.id === null ? 'mailmap' : state.source,
    };
  }
  const viaMailmap = states.length > 1 || state.alias.email !== group.canonicalEmail;
  return {
    draft: newDraft(`unlinked:${groupKey}`, 'unlinked', null, groupKey),
    source: viaMailmap ? 'mailmap' : 'unresolved',
  };
}

function newDraft(
  key: string,
  kind: PersonDraft['kind'],
  githubUserId: number | null,
  unlinkedKey: string | null,
): PersonDraft {
  return {
    key,
    kind,
    githubUserId,
    login: null,
    kindConfirmed: false,
    displayName: '',
    displayNameFromGithub: false,
    avatarUrl: null,
    unlinkedKey,
    absorbsUnlinkedKeys: [],
  };
}

function toAliasDraft(
  { groupKey }: GroupState,
  { alias, emailHmac }: AliasState,
  personKey: string,
  source: AliasSource,
): AliasDraft {
  return {
    emailHmac,
    personKey,
    groupKey,
    source,
    displayName: alias.name,
    commitCount: alias.commitCount,
    sampleCommitSha: alias.authoredSampleSha ?? alias.sampleSha,
    firstSeenAt: alias.firstSeenAt,
    lastSeenAt: alias.lastSeenAt,
  };
}

function finishPerson(draft: PersonDraft, states: readonly AliasState[]): PersonDraft {
  const gitNames = states.flatMap(({ alias }) =>
    alias.names.map(({ name, count }) => ({ name, commitCount: count })),
  );
  const gitName = mostFrequentName(gitNames) ?? '';
  if (draft.githubUserId === null) {
    return {
      ...draft,
      kind: isBot(gitName, { unlinked: true }) ? 'bot' : 'unlinked',
      displayName: displayNameFor({ gitNames }),
    };
  }

  const actor = states.find((state) => state.actor)?.actor ?? null;
  // The login in a noreply address is not trusted for profiles, but it still marks bots.
  const isBotLogin = states.some(({ noreply }) => noreply !== null && isBot(noreply.login));
  const bot = (actor !== null && isBot(actor)) || isBotLogin || (gitName !== '' && isBot(gitName));
  return {
    ...draft,
    kind: bot ? 'bot' : 'user',
    kindConfirmed: actor !== null,
    login: actor?.login ?? null,
    displayName: displayNameFor({ name: actor?.name, login: actor?.login, gitNames }),
    displayNameFromGithub: actor !== null,
    avatarUrl: actor?.avatarUrl ?? null,
  };
}

// A login belongs to one account. If several people claim it, none keeps it.
function dropContestedLogins(drafts: PersonDraft[]): PersonDraft[] {
  const claims = new Map<string, number>();
  for (const { login } of drafts) {
    if (login !== null) claims.set(login.toLowerCase(), (claims.get(login.toLowerCase()) ?? 0) + 1);
  }
  return drafts.map((draft) =>
    draft.login !== null && (claims.get(draft.login.toLowerCase()) ?? 0) > 1
      ? { ...draft, login: null }
      : draft,
  );
}
