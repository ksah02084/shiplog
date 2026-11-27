// Text for the generated images. Names, paths and titles come from GitHub and git, so they are
// untrusted: a string with any character the bundled fonts cannot draw never reaches the renderer,
// because the renderer's answer to a missing glyph is to download a font or an emoji image from a
// CDN, and an image route must make no request at all. Such a string is replaced by a fallback or
// left out, never approximated: no letter is ever altered. Bidirectional and zero-width controls
// (which can reorder or hide text) count as undrawable.

/**
 * Code point ranges (inclusive) that Inter, the Latin and Latin Extended files in `assets/fonts`,
 * has glyphs for and that are safe to draw: ASCII and Latin-1 without the soft hyphen, Latin
 * Extended A and B, a part of Latin Extended Additional, and general punctuation and symbols.
 * Taken from the fonts' cmap tables; `text.test.ts` pins the boundaries.
 */
const DRAWABLE_RANGES: readonly (readonly [number, number])[] = [
  [0x20, 0x7e],
  [0xa0, 0xac],
  [0xae, 0x148],
  [0x14a, 0x1c3],
  [0x1c5, 0x254],
  [0x1e00, 0x1e9b],
  [0x1ef2, 0x1eff],
  [0x2013, 0x2014],
  [0x2018, 0x201a],
  [0x201c, 0x201e],
  [0x2022, 0x2022],
  [0x2026, 0x2026],
  [0x20ac, 0x20ac],
  [0x2122, 0x2122],
  [0x2191, 0x2191],
  [0x2193, 0x2193],
  [0x2212, 0x2212],
];

const ELLIPSIS = '\u2026';

function isDrawable(char: string): boolean {
  const point = char.codePointAt(0) ?? 0;
  return DRAWABLE_RANGES.some(([from, to]) => point >= from && point <= to);
}

/**
 * `value` as one line, exactly as written, or null when any character cannot be drawn with the
 * bundled fonts. Letters are never changed or dropped: a name is either drawn faithfully or
 * replaced by something else by the caller (the login), never approximated. Only white space is
 * normalized (line breaks and tabs become spaces, runs collapse, ends are trimmed), and the text
 * is put in composed form so "e" + accent is one drawable letter.
 */
export function drawExactly(value: string): string | null {
  const spaced = value.normalize('NFC').replace(/[\t\n\r\f\v]+/g, ' ');
  const chars = [...spaced];
  return chars.every(isDrawable) ? spaced.replace(/ +/g, ' ').trim() : null;
}

/** At most `max` (at least 1) characters of a drawable line, the last an ellipsis when it was cut. */
export function truncate(line: string, max: number): string {
  const chars = [...line];
  const limit = Math.max(1, max);
  return chars.length <= limit
    ? line
    : `${chars
        .slice(0, limit - 1)
        .join('')
        .trimEnd()}${ELLIPSIS}`;
}

/**
 * `value` as one drawable line of at most `max` characters, or an empty string when any character
 * cannot be drawn exactly (callers fall back to another string or leave the line out).
 */
export function ogText(value: string, max: number): string {
  const line = drawExactly(value);
  return line === null ? '' : truncate(line, max);
}

/**
 * A person's name for an image: the display name when every character can be drawn, otherwise the
 * login, otherwise `fallback` (a person without a login). "Jos\u00E9 \u5C71\u7530" becomes the
 * login, and so does a name with a letter the fonts lack.
 */
export function ogName(
  displayName: string,
  login: string | null,
  max: number,
  fallback = 'Contributor',
): string {
  const name = ogText(displayName, max);
  if (name !== '') return name;
  return (login ? ogText(login, max) : '') || fallback;
}
