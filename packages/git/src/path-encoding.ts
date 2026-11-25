const FATAL_UTF8 = new TextDecoder('utf-8', { fatal: true });

export interface DecodedPath {
  path: string;
  /** True when the bytes were not valid UTF-8 and `path` is the C-quoted form. */
  isEscaped: boolean;
}

const NAMED_ESCAPES = new Map<number, string>([
  [0x07, '\\a'],
  [0x08, '\\b'],
  [0x09, '\\t'],
  [0x0a, '\\n'],
  [0x0b, '\\v'],
  [0x0c, '\\f'],
  [0x0d, '\\r'],
  [0x22, '\\"'],
  [0x5c, '\\\\'],
]);

/** Decodes a raw path; paths that are not valid UTF-8 come back C-quoted, so they stay distinct. */
export function decodePath(bytes: Buffer): DecodedPath {
  try {
    return { path: FATAL_UTF8.decode(bytes), isEscaped: false };
  } catch {
    return { path: escapePathBytes(bytes), isEscaped: true };
  }
}

/**
 * Git-style C-quoting without the surrounding quotes: `\\`, `\"`, `\a \b \t \n \v \f \r`, and every
 * other control byte or byte >= 0x80 as a three-digit octal escape (Latin-1 `café` is `caf\351`).
 * Unique per byte sequence and reversible with `unescapePathBytes`. A valid UTF-8 path that itself
 * contains such a backslash sequence would look identical, which is why entries carry a flag.
 */
export function escapePathBytes(bytes: Buffer): string {
  let out = '';
  for (const byte of bytes) {
    const named = NAMED_ESCAPES.get(byte);
    if (named !== undefined) out += named;
    else if (byte < 0x20 || byte >= 0x7f) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(byte);
  }
  return out;
}

const UNESCAPES = new Map<string, number>(
  [...NAMED_ESCAPES].map(([byte, text]) => [text.slice(1), byte]),
);

/** Inverse of `escapePathBytes`. */
export function unescapePathBytes(escaped: string): Buffer {
  const bytes: number[] = [];
  for (let i = 0; i < escaped.length; i++) {
    const char = escaped.charAt(i);
    if (char !== '\\') {
      bytes.push(char.charCodeAt(0));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(escaped.slice(i + 1, i + 4))?.[0];
    if (octal !== undefined) {
      bytes.push(Number.parseInt(octal, 8));
      i += 3;
      continue;
    }
    const named = UNESCAPES.get(escaped.charAt(i + 1));
    if (named === undefined) throw new RangeError('invalid escape sequence');
    bytes.push(named);
    i += 1;
  }
  return Buffer.from(bytes);
}
