/** A `.mailmap` lookup following git's semantics (gitmailmap(5)). */
export interface Mailmap {
  /** Maps a commit identity to its canonical one; unchanged when no entry applies. */
  resolve(name: string, email: string): { name: string; email: string };
}

interface Replacement {
  name: string | null;
  email: string | null;
}

interface Entry extends Replacement {
  /** Entries that only apply to one commit name (form 4), keyed by lowercased name. */
  byName: Map<string, Replacement>;
}

interface ParsedPart {
  name: string;
  email: string;
  rest: string;
}

// Mirrors parse_name_and_email in git's mailmap.c: text before `<` is the name, between `<`
// and `>` is the email, and whatever follows is left for the next part.
function parsePart(text: string, allowEmptyEmail: boolean): ParsedPart | null {
  const left = text.indexOf('<');
  if (left === -1) return null;
  const right = text.indexOf('>', left + 1);
  if (right === -1) return null;
  const email = text.slice(left + 1, right).trim();
  if (!allowEmptyEmail && email === '') return null;
  return { name: text.slice(0, left).trim(), email, rest: text.slice(right + 1) };
}

function orNull(value: string): string | null {
  return value === '' ? null : value;
}

function addEntry(
  entries: Map<string, Entry>,
  oldName: string | null,
  oldEmail: string,
  replacement: Replacement,
): void {
  const key = oldEmail.toLowerCase();
  let entry = entries.get(key);
  if (!entry) {
    entry = { name: null, email: null, byName: new Map() };
    entries.set(key, entry);
  }
  if (oldName === null) {
    // Later email-only lines refine earlier ones field by field, as in git.
    if (replacement.name !== null) entry.name = replacement.name;
    if (replacement.email !== null) entry.email = replacement.email;
  } else {
    entry.byName.set(oldName.toLowerCase(), replacement);
  }
}

/**
 * Parses `.mailmap` text. Supports the four line forms (METRICS §2.2 step 1):
 * `Proper Name <commit@email>`, `<proper@email> <commit@email>`,
 * `Proper Name <proper@email> <commit@email>` and
 * `Proper Name <proper@email> Commit Name <commit@email>`. Lines starting with `#` are comments;
 * text after the last `>` that has no `<` is ignored. Emails and commit names match
 * case-insensitively.
 */
export function parseMailmap(text: string): Mailmap {
  const entries = new Map<string, Entry>();
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#')) continue;
    const first = parsePart(line, false);
    if (!first) continue;
    const second = parsePart(first.rest, true);
    if (!second) {
      if (first.name !== '') {
        addEntry(entries, null, first.email, { name: first.name, email: null });
      }
    } else if (second.email !== '') {
      addEntry(entries, orNull(second.name), second.email, {
        name: orNull(first.name),
        email: first.email,
      });
    }
  }

  return {
    resolve(name, email) {
      const entry = entries.get(email.trim().toLowerCase());
      if (!entry) return { name, email };
      const replacement = entry.byName.get(name.trim().toLowerCase()) ?? entry;
      return { name: replacement.name ?? name, email: replacement.email ?? email };
    },
  };
}
