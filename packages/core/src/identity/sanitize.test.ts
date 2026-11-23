import { describe, expect, test } from 'vitest';
import { sanitizeGitName } from './sanitize';

describe('sanitizeGitName', () => {
  test.each([
    ['plain name', 'Ada Lovelace', 'Ada Lovelace'],
    ['trims', '  Ada  ', 'Ada'],
    ['name with angle-bracket email', 'Ada <ada@example.com>', 'Ada'],
    ['only an angle-bracket email', '<ada@example.com>', ''],
    ['bare email', 'ada@example.com', 'ada'],
    ['bare email with text before', 'Ada L ada@example.com', 'Ada L ada'],
    ['email in the middle', 'Ada <a@b.c> Lovelace', 'Ada  Lovelace'],
    ['unclosed bracket', 'Ada <ada@example.com', 'Ada'],
    ['name starting with @', '@ada', ''],
    ['bot name keeps brackets', 'dependabot[bot]', 'dependabot[bot]'],
    ['empty', '', ''],
    ['whitespace only', '   ', ''],
  ])('%s', (_label, input, expected) => {
    expect(sanitizeGitName(input)).toBe(expected);
  });

  test('never leaves an @ behind', () => {
    for (const input of ['a@b@c', '<x> y@z <w@v>', '@@', 'n@m <e@f>']) {
      expect(sanitizeGitName(input)).not.toContain('@');
    }
  });
});
