/** The `linguist-*` attributes that influence classification (METRICS §2.5 rule 1). */
export type LinguistAttribute = 'vendored' | 'generated' | 'documentation';

/** `true` = set, `false` = explicitly unset; undefined = unspecified (never mentioned or reset). */
export type AttributeValues = Partial<Record<LinguistAttribute, boolean | undefined>>;

interface AttributeRule {
  matches: RegExp;
  values: AttributeValues;
}

interface GitAttributesData {
  /** In file order; later rules override earlier ones. */
  rules: readonly AttributeRule[];
}

declare const gitAttributesBrand: unique symbol;

/** Parsed `.gitattributes`; opaque, build it with `parseGitattributes`. */
export interface GitAttributes {
  readonly [gitAttributesBrand]: true;
}

const ATTRIBUTE_RE = /^(-|!)?linguist-(vendored|generated|documentation)(?:=(true|false))?$/;

function escapeRegex(char: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
}

/** Translates `[...]` / `[!...]` at `start`; returns the regex source and next index, or null. */
function bracketToRegex(glob: string, start: number): { source: string; next: number } | null {
  let i = start + 1;
  const isNegated = glob[i] === '!' || glob[i] === '^';
  if (isNegated) i++;
  const contentStart = i;
  i++; // the first character is literal even when it is `]`
  while (i < glob.length && glob[i] !== ']') i++;
  if (i >= glob.length) return null;
  const content = glob.slice(contentStart, i).replace(/[\\^[\]]/g, '\\$&');
  // The lookahead keeps a class (even a negated one) from matching a path separator.
  return { source: `(?!/)[${isNegated ? '^' : ''}${content}]`, next: i + 1 };
}

/**
 * Translates a gitattributes pattern. `*` and `?` stay within a segment; `**` is special only as
 * a leading `**` + `/`, a middle `/**/ ` or a trailing `; /**`, otherwise it acts like `*`.
 */
function globToRegex(pattern: string): RegExp {
  const isAnchored = pattern.includes('/');
  const glob = pattern.replace(/^\//, '');
  let body = '';
  let i = 0;
  while (i < glob.length) {
    const char = glob[i] as string;
    if (i === 0 && glob.startsWith('**/')) {
      body += '(?:.*/)?';
      i += 3;
    } else if (glob.startsWith('/**/', i)) {
      body += '/(?:.*/)?';
      i += 4;
    } else if (glob.startsWith('/**', i) && i + 3 === glob.length) {
      body += '/.*';
      i += 3;
    } else if (char === '*') {
      while (glob[i] === '*') i++;
      body += '[^/]*';
    } else if (char === '?') {
      body += '[^/]';
      i++;
    } else if (char === '[') {
      const bracket = bracketToRegex(glob, i);
      body += bracket ? bracket.source : '\\[';
      i = bracket ? bracket.next : i + 1;
    } else {
      body += escapeRegex(char);
      i++;
    }
  }
  // Without a slash the pattern matches the basename at any depth.
  return new RegExp(`^${isAnchored ? '' : '(?:.*/)?'}${body}$`);
}

function parseAttributes(tokens: readonly string[]): AttributeValues {
  const values: AttributeValues = {};
  for (const token of tokens) {
    const match = ATTRIBUTE_RE.exec(token);
    if (!match) continue;
    const name = match[2] as LinguistAttribute;
    // `!attr` resets to unspecified; the key stays so it overrides earlier matches when merged.
    if (match[1] === '!') values[name] = undefined;
    else values[name] = match[1] === '-' ? false : match[3] !== 'false';
  }
  return values;
}

/** Parses the relevant `linguist-*` rules from a `.gitattributes` file. */
export function parseGitattributes(text: string): GitAttributes {
  const rules: AttributeRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith('[attr]')) continue;
    const [pattern, ...tokens] = line.split(/\s+/);
    if (!pattern) continue;
    const values = parseAttributes(tokens);
    if (Object.keys(values).length > 0) rules.push({ matches: globToRegex(pattern), values });
  }
  return { rules } as unknown as GitAttributes;
}

/** Effective attribute values for a path: the last matching rule wins per attribute. */
export function attributesFor(attributes: GitAttributes, path: string): AttributeValues {
  const result: AttributeValues = {};
  for (const rule of (attributes as unknown as GitAttributesData).rules) {
    if (rule.matches.test(path)) Object.assign(result, rule.values);
  }
  return result;
}
