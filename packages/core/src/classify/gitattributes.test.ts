import { describe, expect, test } from 'vitest';
import { attributesFor, parseGitattributes } from './gitattributes';

describe('parseGitattributes', () => {
  test.each([
    ['*.js linguist-vendored', 'a/b.js', { vendored: true }],
    ['*.js linguist-vendored=true', 'b.js', { vendored: true }],
    ['*.js -linguist-vendored', 'b.js', { vendored: false }],
    ['*.js linguist-generated=false', 'b.js', { generated: false }],
    ['*.js linguist-documentation', 'b.js', { documentation: true }],
    ['*.js text eol=lf linguist-generated', 'b.js', { generated: true }],
    ['*.js !linguist-vendored', 'b.js', { vendored: undefined }],
    ['*.js diff=foo', 'b.js', {}],
    ['# *.js linguist-vendored', 'b.js', {}],
    ['[attr]x linguist-vendored', 'b.js', {}],
    ['', 'b.js', {}],
    ['*.js linguist-vendored\r\n', 'b.js', { vendored: true }],
  ])('%j on %s', (text, path, expected) => {
    expect(attributesFor(parseGitattributes(text), path)).toEqual(expected);
  });

  test('later rules override earlier ones per attribute', () => {
    const attrs = parseGitattributes('*.js linguist-vendored\nlib/*.js -linguist-vendored');
    expect(attributesFor(attrs, 'lib/a.js')).toEqual({ vendored: false });
    expect(attributesFor(attrs, 'src/a.js')).toEqual({ vendored: true });
  });

  test.each([
    ['vendor', 'vendor', true],
    ['vendor', 'src/vendor', true],
    ['vendor', 'vendor/a.js', false],
    ['*.min.js', 'deep/er/a.min.js', true],
    ['/root.txt', 'root.txt', true],
    ['/root.txt', 'a/root.txt', false],
    ['docs/*', 'docs/a.md', true],
    ['docs/*', 'docs/sub/a.md', false],
    ['docs/**', 'docs/sub/a.md', true],
    ['**/gen/*.ts', 'gen/a.ts', true],
    ['**/gen/*.ts', 'x/y/gen/a.ts', true],
    ['a?c.js', 'abc.js', true],
    ['a?c.js', 'a/c.js', false],
    ['src/a.b', 'src/axb', false],
    ['src/', 'src/a.js', false],
    ['*.[ch]', 'src/a.c', true],
    ['*.[ch]', 'a.h', true],
    ['*.[ch]', 'a.o', false],
    ['*.[!ch]', 'a.o', true],
    ['*.[!ch]', 'a.c', false],
    ['*.[^ch]', 'a.o', true],
    ['*.[a-c]', 'a.b', true],
    ['*.[a-c]', 'a.d', false],
    ['a[/]b', 'a/b', false],
    ['a/[!x]b', 'a//b', false],
    ['*.[]]', 'a.]', true],
    ['a[b', 'a[b', true],
    ['**/gen', 'gen', true],
    ['**/gen', 'x/y/gen', true],
    ['a/**/c.js', 'a/c.js', true],
    ['a/**/c.js', 'a/b/c.js', true],
    ['a/**/c.js', 'a/b/d/c.js', true],
    ['a/**/c.js', 'x/a/c.js', false],
    ['a/**', 'a/b/c.js', true],
    ['a/**', 'a/b.js', true],
    ['a/**', 'b/a/c.js', false],
    ['a/**c.js', 'a/b/c.js', false],
    ['a/**c.js', 'a/bc.js', true],
    ['a/b**', 'a/b/c.js', false],
    ['a/b**', 'a/bcd', true],
  ])('pattern %s vs %s -> %s', (pattern, path, expected) => {
    const attrs = parseGitattributes(`${pattern} linguist-vendored`);
    expect(attributesFor(attrs, path).vendored === true).toBe(expected);
  });

  test('!attr resets an earlier match to unspecified', () => {
    const attrs = parseGitattributes(
      'legacy/** linguist-vendored\nlegacy/mine/** !linguist-vendored',
    );
    expect(attributesFor(attrs, 'legacy/other/x.js').vendored).toBe(true);
    expect(attributesFor(attrs, 'legacy/mine/x.js').vendored).toBeUndefined();
  });

  test('!attr after an unset clears the unset', () => {
    const attrs = parseGitattributes('* -linguist-vendored\n* !linguist-vendored');
    expect(attributesFor(attrs, 'a.js').vendored).toBeUndefined();
  });
});
