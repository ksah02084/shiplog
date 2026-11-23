import type { GithubActor } from '../types';

// METRICS §2.3
const KNOWN_BOTS: ReadonlySet<string> = new Set([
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
]);

const BOT_SUFFIX = '[bot]';
const UNLINKED_BOT_NAME_RE = /\[bot\]$|^bot$|-bot$/i;

/**
 * Whether a GitHub actor, or a login / git name, is an automated account (METRICS §2.3).
 * Actors match by type, `[bot]` suffix or known name. Strings match by `[bot]` suffix or known
 * name (case-insensitive, with or without the suffix); pass `unlinked` for a git name of a person
 * with no GitHub account, which additionally matches `bot` and `*-bot`.
 */
export function isBot(
  actorOrName: Pick<GithubActor, 'login' | 'isBot'> | string,
  opts: { unlinked?: boolean } = {},
): boolean {
  if (typeof actorOrName !== 'string') {
    return actorOrName.isBot || isBot(actorOrName.login);
  }
  const name = actorOrName.trim().toLowerCase();
  if (name.endsWith(BOT_SUFFIX)) return true;
  if (KNOWN_BOTS.has(name)) return true;
  return opts.unlinked === true && UNLINKED_BOT_NAME_RE.test(name);
}
