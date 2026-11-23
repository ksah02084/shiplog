/**
 * Makes a git name safe to store and display: some tools write the email into the name field
 * (`ada@example.com`, `Ada <ada@example.com>`). Strips `<...>` parts and, if an `@` is still
 * present, keeps only the text before it. Returns `''` when nothing is left.
 */
export function sanitizeGitName(name: string): string {
  const withoutAngles = name.replace(/<[^>]*>?/g, '').trim();
  const at = withoutAngles.indexOf('@');
  return (at === -1 ? withoutAngles : withoutAngles.slice(0, at)).trim();
}
