import { describe, expect, test } from 'vitest';
import { drawExactly, ogName, ogText, truncate } from './text';

// Controls that must never reach the renderer, written as code points so they stay visible here.
const COMBINING_ACUTE = String.fromCodePoint(0x301);
const RLO = String.fromCodePoint(0x202e);
const PDF = String.fromCodePoint(0x202c);
const ZWSP = String.fromCodePoint(0x200b);
const ZWJ = String.fromCodePoint(0x200d);
const LRI = String.fromCodePoint(0x2066);
const NUL = String.fromCodePoint(0);
const ROCKET = String.fromCodePoint(0x1f680);
// Letters outside the bundled fonts: Latin Extended Additional beyond the Vietnamese-free subset.
const E_CIRCUMFLEX_TILDE = String.fromCodePoint(0x1ec5);

describe('drawExactly', () => {
  test('returns text the fonts can draw, exactly as written', () => {
    expect(drawExactly('Ada Lovelace')).toBe('Ada Lovelace');
    expect(drawExactly('Zażółć gęślą jaźń')).toBe('Zażółć gęślą jaźń');
    expect(drawExactly('Ștefan Řehoř Őz')).toBe('Ștefan Řehoř Őz');
    expect(drawExactly('<script>alert("x")</script>')).toBe('<script>alert("x")</script>');
  });

  test('puts combining sequences in composed form, which is still the same letter', () => {
    expect(drawExactly(`Cafe${COMBINING_ACUTE}`)).toBe('Café');
  });

  test('normalizes only white space', () => {
    expect(drawExactly('  many\n\nlines\t here  ')).toBe('many lines here');
  });

  test('is null when any character cannot be drawn: it never alters or drops a letter', () => {
    expect(drawExactly(`Nguy${E_CIRCUMFLEX_TILDE}n`)).toBeNull();
    expect(drawExactly('José 山田')).toBeNull();
    expect(drawExactly(`shipped ${ROCKET} it`)).toBeNull();
    expect(drawExactly('مرحبا')).toBeNull();
    expect(drawExactly(`line${NUL}one`)).toBeNull();
  });

  test('treats bidirectional and zero-width controls as undrawable', () => {
    expect(drawExactly(`abc${RLO}def${PDF}`)).toBeNull();
    expect(drawExactly(`a${ZWSP}b`)).toBeNull();
    expect(drawExactly(`a${ZWJ}b`)).toBeNull();
    expect(drawExactly(`a${LRI}b`)).toBeNull();
  });
});

describe('truncate and ogText', () => {
  test('cut with an ellipsis and never beyond the limit', () => {
    const cut = truncate('a'.repeat(200), 10);
    expect([...cut]).toHaveLength(10);
    expect(cut.endsWith('…')).toBe(true);
    expect(truncate('short', 10)).toBe('short');
    expect(truncate('exactly10!', 10)).toBe('exactly10!');
    expect(truncate('abc', 1)).toBe('…');
  });

  test('ogText is an exact line cut to length, or empty', () => {
    expect(ogText('Ada Lovelace', 40)).toBe('Ada Lovelace');
    expect([...ogText('N'.repeat(100), 20)]).toHaveLength(20);
    expect(ogText('李雷', 40)).toBe('');
  });
});

describe('ogName', () => {
  test('uses the display name when every character can be drawn', () => {
    expect(ogName('Ada Lovelace', 'ada-l', 30)).toBe('Ada Lovelace');
    expect(ogName('Zażółć', 'z', 30)).toBe('Zażółć');
  });

  test('falls back to the login when any character cannot be drawn exactly', () => {
    expect(ogName('José 山田', 'jose-y', 30)).toBe('jose-y');
    expect(ogName(`Nguy${E_CIRCUMFLEX_TILDE}n`, 'nguyen', 30)).toBe('nguyen');
    expect(ogName(`Ada ${ROCKET}`, 'ada-l', 30)).toBe('ada-l');
    expect(ogName('محمد', 'mohammed', 30)).toBe('mohammed');
  });

  test('falls back to a neutral word for a person with no login and no drawable name', () => {
    expect(ogName('李雷', null, 30)).toBe('Contributor');
    expect(ogName('', null, 30)).toBe('Contributor');
    expect(ogName('', 'plain', 30)).toBe('plain');
  });

  test('truncates a very long name', () => {
    expect([...ogName('N'.repeat(100), 'n', 20)]).toHaveLength(20);
  });
});
