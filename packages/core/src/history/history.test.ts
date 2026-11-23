import { describe, expect, test } from 'vitest';
import { parseConventional } from './conventional';
import { parseCoAuthorTrailer, parsePrSuffix, parseReverts } from './trailers';

describe('parseConventional', () => {
  test.each([
    ['feat: add x', { type: 'feat', scope: null, isBreaking: false }],
    ['fix(api): handle null', { type: 'fix', scope: 'api', isBreaking: false }],
    ['feat(core)!: drop v1', { type: 'feat', scope: 'core', isBreaking: true }],
    ['refactor!: big change', { type: 'refactor', scope: null, isBreaking: true }],
    ['FEAT: shouting', { type: 'feat', scope: null, isBreaking: false }],
    ['chore(): empty scope', { type: 'chore', scope: null, isBreaking: false }],
    ['feat(a b): spaced scope', { type: 'feat', scope: 'a b', isBreaking: false }],
    ['docs:no space', { type: 'docs', scope: null, isBreaking: false }],
  ])('%s', (subject, expected) => {
    expect(parseConventional(subject)).toEqual(expected);
  });

  test.each(['Add a thing', 'feat add x', ': no type', 'feat (x): space before scope', ''])(
    'rejects %j',
    (subject) => {
      expect(parseConventional(subject)).toBeNull();
    },
  );
});

describe('parseCoAuthorTrailer', () => {
  test.each([
    ['Ada Lovelace <ada@example.com>', { name: 'Ada Lovelace', email: 'ada@example.com' }],
    ['  Ada <ada@example.com>  ', { name: 'Ada', email: 'ada@example.com' }],
    ['<ada@example.com>', { name: '', email: 'ada@example.com' }],
    [
      'Ada Q. Public <A.B+tag@Example.COM>',
      { name: 'Ada Q. Public', email: 'A.B+tag@Example.COM' },
    ],
  ])('%s', (value, expected) => {
    expect(parseCoAuthorTrailer(value)).toEqual(expected);
  });

  test.each(['Ada', 'Ada <not-an-email>', 'Ada <a@b.c> trailing', '', 'Ada <a@b.c'])(
    'rejects %j',
    (value) => {
      expect(parseCoAuthorTrailer(value)).toBeNull();
    },
  );
});

describe('parseReverts', () => {
  const full = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const sha256 = `${full}a1b2c3d4e5f60718293a4b5c`;
  test.each([
    [`Revert "x"\n\nThis reverts commit ${full}.`, [full]],
    [`This reverts commit ${full.toUpperCase()}`, [full]],
    ['This reverts commit abc1234, because', ['abc1234']],
    [`body\nThis reverts commit ${full}\nmore`, [full]],
    [`This reverts commit ${sha256}.`, [sha256]],
    [`This reverts commit ${full}.\nThis reverts commit abc1234.`, [full, 'abc1234']],
    [`This reverts commit ${full}.\nThis reverts commit ${full}.`, [full]],
  ])('%j', (body, expected) => {
    expect(parseReverts(body)).toEqual(expected);
  });

  test.each([
    '',
    'reverts commit abc1234',
    'This reverts commit abc12',
    'This reverts commit xyz1234',
  ])('no match: %j', (body) => {
    expect(parseReverts(body)).toEqual([]);
  });
});

describe('parsePrSuffix', () => {
  test.each([
    ['feat: add x (#123)', 123],
    ['fix: y (#7)  ', 7],
    ['Merge thing (#1) (#2)', 2],
    ['x (#9007199254740991)', 9007199254740991],
  ])('%s', (subject, expected) => {
    expect(parsePrSuffix(subject)).toBe(expected);
  });

  test.each([
    'feat: x',
    '(#12) start only',
    'fix (#12) middle',
    'x (#)',
    'x (#12a)',
    'x (12)',
    'x (#9007199254740993)',
  ])('null for %j', (subject) => {
    expect(parsePrSuffix(subject)).toBeNull();
  });
});
