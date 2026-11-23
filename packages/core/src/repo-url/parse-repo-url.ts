import { AppError } from '../errors';

export interface ParsedRepoUrl {
  owner: string;
  name: string;
  /** Lowercase `owner/name`, the canonical identity of a repository. */
  key: string;
}

interface RepoPath {
  path: string;
  /** Bare `owner/repo` must have exactly two segments; URLs may carry extra path. */
  isExact: boolean;
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);
const SCP_RE = /^git@github\.com:(.+)$/i;
/** First path segments GitHub reserves for its own pages; they can never be an owner. */
const RESERVED_OWNERS = new Set([
  'settings',
  'orgs',
  'organizations',
  'marketplace',
  'explore',
  'topics',
  'trending',
  'collections',
  'sponsors',
  'features',
  'about',
  'login',
  'join',
  'notifications',
  'new',
  'pulls',
  'issues',
  'apps',
  'users',
  'enterprise',
  'site',
]);
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const HOST_PREFIX_RE = /^(?:www\.)?github\.com\/(.*)$/i;

function invalid(input: string, reason: string): AppError {
  return new AppError('INVALID_REPO_URL', `invalid repository url: ${reason}`, {
    details: { length: input.length },
  });
}

function withoutQueryOrHash(path: string): string {
  return path.split(/[?#]/)[0] ?? '';
}

/** Extracts the `/owner/repo[/...]` part; null when the host is not GitHub. */
function extractPath(text: string): RepoPath | null {
  const scp = SCP_RE.exec(text);
  if (scp) return { path: withoutQueryOrHash(scp[1] ?? ''), isExact: false };

  if (SCHEME_RE.test(text)) {
    const url = URL.parse(text);
    const isGithub =
      url !== null &&
      ['http:', 'https:', 'ssh:'].includes(url.protocol) &&
      GITHUB_HOSTS.has(url.hostname);
    if (!isGithub) return null;
    // Credentials in a URL are secrets: refuse rather than parse (ssh keeps its `git@` user).
    const hasCredentials =
      url.protocol === 'ssh:' ? url.password !== '' : url.username !== '' || url.password !== '';
    if (hasCredentials) throw invalid(text, 'credentials are not allowed');
    return { path: url.pathname, isExact: false };
  }

  const prefixed = HOST_PREFIX_RE.exec(text);
  if (prefixed) return { path: withoutQueryOrHash(prefixed[1] ?? ''), isExact: false };
  return { path: text, isExact: true };
}

/**
 * Parses `owner/repo`, GitHub web, git@ and ssh:// forms into an owner, name and lowercase key.
 * Throws `INVALID_REPO_URL` for anything else, including other hosts.
 */
export function parseRepoUrl(input: string): ParsedRepoUrl {
  const text = input.trim();
  const found = extractPath(text);
  if (!found) throw invalid(text, 'unsupported host');

  const segments = found.path.split('/').filter(Boolean);
  const [owner, rawName] = segments;
  if (!owner || !rawName || (found.isExact && segments.length !== 2)) {
    throw invalid(text, 'expected owner/repo');
  }

  const name = rawName.endsWith('.git') ? rawName.slice(0, -4) : rawName;
  if (!OWNER_RE.test(owner) || RESERVED_OWNERS.has(owner.toLowerCase()))
    throw invalid(text, 'bad owner');
  if (!NAME_RE.test(name) || name === '.' || name === '..')
    throw invalid(text, 'bad repository name');
  return { owner, name, key: `${owner}/${name}`.toLowerCase() };
}
