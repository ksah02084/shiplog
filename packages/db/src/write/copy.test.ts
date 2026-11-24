import { describe, expect, test } from 'vitest';
import { arrayLiteral, copyField, copyLine, escapeCopyText } from './copy';

describe('escapeCopyText', () => {
  test.each([
    ['plain', 'plain'],
    ['a\tb', 'a\\tb'],
    ['line1\nline2', 'line1\\nline2'],
    ['cr\rhere', 'cr\\rhere'],
    ['back\\slash', 'back\\\\slash'],
    ['\\N', '\\\\N'], // a literal backslash-N is not NULL
    ['\\t is not a tab', '\\\\t is not a tab'],
    ['tab\t\\n\nmix', 'tab\\t\\\\n\\nmix'],
    ['caf\\351.txt', 'caf\\\\351.txt'], // a git C-quoted path keeps its backslash
    ['日本語/ファイル.ts', '日本語/ファイル.ts'],
    ["quote\"s and 'single'", "quote\"s and 'single'"],
    ['', ''],
  ])('%j', (input, expected) => {
    expect(escapeCopyText(input)).toBe(expected);
  });

  test('a NUL character is refused', () => {
    expect(() => escapeCopyText('a\0b')).toThrow(/NUL/);
  });
});

describe('arrayLiteral', () => {
  test.each([
    [[1, 2, 3], '{1,2,3}'],
    [[], '{}'],
    [['a', 'b'], '{"a","b"}'],
    [
      ['with "quote"', 'back\\slash', 'comma, here', '{brace}'],
      '{"with \\"quote\\"","back\\\\slash","comma, here","{brace}"}',
    ],
    [[1, null], '{1,NULL}'],
    [['NULL'], '{"NULL"}'], // the string NULL stays a string
  ])('%j', (input, expected) => {
    expect(arrayLiteral(input)).toBe(expected);
  });
});

describe('copyField', () => {
  test('NULLs, booleans, numbers and dates', () => {
    expect(copyField(null)).toBe('\\N');
    expect(copyField(undefined)).toBe('\\N');
    expect(copyField(true)).toBe('t');
    expect(copyField(false)).toBe('f');
    expect(copyField(0)).toBe('0');
    expect(copyField(-1.5e-7)).toBe('-1.5e-7');
    expect(copyField(Number.NaN)).toBe('NaN');
    expect(copyField(new Date('2026-01-05T10:00:00.000Z'))).toBe('2026-01-05T10:00:00.000Z');
  });

  test('a string that looks like NULL is escaped, not NULL', () => {
    expect(copyField('\\N')).toBe('\\\\N');
    expect(copyField('NULL')).toBe('NULL');
  });

  test('arrays are escaped after being formatted (text arrays with backslashes and tabs)', () => {
    expect(copyField([1, 2])).toBe('{1,2}');
    expect(copyField(['a\tb', 'c\\d'])).toBe('{"a\\tb","c\\\\\\\\d"}');
  });

  test('objects become JSON with the text escapes applied', () => {
    expect(copyField({ path: 'a\tb\\c', n: 1 })).toBe('{"path":"a\\\\tb\\\\\\\\c","n":1}');
    expect(copyField({ generated: 0, source: 12.5 })).toBe('{"generated":0,"source":12.5}');
    // JSON itself escapes newlines as \n; COPY then doubles the backslash.
    expect(copyField({ s: 'x\ny' })).toBe('{"s":"x\\\\ny"}');
  });
});

describe('copyLine', () => {
  test('joins fields with tabs and ends with a newline; no raw delimiter survives in a field', () => {
    const line = copyLine(['a\tb', 'c\nd', null, 3, ['x'], { k: 'v' }]);
    expect(line).toBe('a\\tb\tc\\nd\t\\N\t3\t{"x"}\t{"k":"v"}\n');
    expect(line.slice(0, -1).split('\t')).toHaveLength(6);
    expect(line.split('\n')).toHaveLength(2);
  });

  test('nasty paths cannot break out of their field', () => {
    for (const path of ['a\tb\n', '\\', '\\\\n', 'x\r\ny', '\t\t', 'tab\\there']) {
      const line = copyLine(['id', path, 'tail']);
      expect(line.endsWith('\n')).toBe(true);
      expect(line.slice(0, -1)).not.toMatch(/[\n\r]/);
      expect(line.slice(0, -1).split('\t')).toHaveLength(3);
    }
  });
});
