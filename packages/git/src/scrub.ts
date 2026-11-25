const USERINFO_RE = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
const AUTH_HEADER_RE = /(authorization:\s*(?:basic|bearer)\s+)\S+/gi;

/** Removes known secrets, URL userinfo and authorization header values from `text`. */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.split(secret).join('***');
  }
  return out.replace(USERINFO_RE, '$1***@').replace(AUTH_HEADER_RE, '$1***');
}
