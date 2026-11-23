export type Noreply =
  | { kind: 'new'; id: number; login: string }
  | { kind: 'legacy'; login: string };

// Logins start and end with a letter or digit; `_` is allowed for enterprise managed users
// (`name_shortcode`); bots carry a `[bot]` suffix.
const LOGIN = '[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?(?:\\[bot\\])?';
const DOMAIN = '@users\\.noreply\\.github\\.com';
const NEW_NOREPLY_RE = new RegExp(`^(\\d{1,15})\\+(${LOGIN})${DOMAIN}$`, 'i');
const LEGACY_NOREPLY_RE = new RegExp(`^(${LOGIN})${DOMAIN}$`, 'i');

/**
 * Parses GitHub noreply addresses (METRICS §2.2 steps 2 and 3): `<id>+<login>@users.noreply.github.com`
 * carries the numeric user id; the legacy `<login>@users.noreply.github.com` carries only a login.
 * The domain matches case-insensitively and the login keeps its case.
 */
export function parseNoreply(email: string): Noreply | null {
  const trimmed = email.trim();
  const current = NEW_NOREPLY_RE.exec(trimmed);
  if (current?.[1] && current[2]) {
    const id = Number(current[1]);
    return id > 0 ? { kind: 'new', id, login: current[2] } : null;
  }
  const legacy = LEGACY_NOREPLY_RE.exec(trimmed);
  return legacy?.[1] ? { kind: 'legacy', login: legacy[1] } : null;
}
