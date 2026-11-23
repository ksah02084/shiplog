import { describe, expect, test } from 'vitest';
import { parseMailmap } from './mailmap';

const PROPER = 'Ada Lovelace';

describe('parseMailmap forms', () => {
  const cases: {
    label: string;
    mailmap: string;
    name: string;
    email: string;
    expected: { name: string; email: string };
  }[] = [
    {
      label: 'form 1: name only, keeps the email, any commit name',
      mailmap: `${PROPER} <ada@example.com>`,
      name: 'ada l',
      email: 'ada@example.com',
      expected: { name: PROPER, email: 'ada@example.com' },
    },
    {
      label: 'form 2: email only, keeps the commit name',
      mailmap: '<ada@example.com> <old@example.com>',
      name: 'Whoever',
      email: 'old@example.com',
      expected: { name: 'Whoever', email: 'ada@example.com' },
    },
    {
      label: 'form 3: name and email, matched by email alone',
      mailmap: `${PROPER} <ada@example.com> <old@example.com>`,
      name: 'Anything',
      email: 'old@example.com',
      expected: { name: PROPER, email: 'ada@example.com' },
    },
    {
      label: 'form 4: matched by email and name',
      mailmap: `${PROPER} <ada@example.com> Old Name <old@example.com>`,
      name: 'Old Name',
      email: 'old@example.com',
      expected: { name: PROPER, email: 'ada@example.com' },
    },
    {
      label: 'form 4: other commit name is not remapped',
      mailmap: `${PROPER} <ada@example.com> Old Name <old@example.com>`,
      name: 'Someone Else',
      email: 'old@example.com',
      expected: { name: 'Someone Else', email: 'old@example.com' },
    },
    {
      label: 'form 4: commit name matches case-insensitively',
      mailmap: `${PROPER} <ada@example.com> Old Name <old@example.com>`,
      name: 'OLD name',
      email: 'old@example.com',
      expected: { name: PROPER, email: 'ada@example.com' },
    },
    {
      label: 'email matching is case-insensitive on both sides',
      mailmap: `${PROPER} <Ada@Example.com> <OLD@example.COM>`,
      name: 'x',
      email: 'Old@Example.com',
      expected: { name: PROPER, email: 'Ada@Example.com' },
    },
    {
      label: 'unlisted email is unchanged',
      mailmap: `${PROPER} <ada@example.com> <old@example.com>`,
      name: 'Bob',
      email: 'bob@example.com',
      expected: { name: 'Bob', email: 'bob@example.com' },
    },
    {
      label: 'form 1 name does not remap the email',
      mailmap: `${PROPER} <ada@example.com>`,
      name: 'x',
      email: 'ADA@example.com',
      expected: { name: PROPER, email: 'ADA@example.com' },
    },
  ];

  test.each(cases)('$label', ({ mailmap, name, email, expected }) => {
    expect(parseMailmap(mailmap).resolve(name, email)).toEqual(expected);
  });
});

describe('parseMailmap text handling', () => {
  test('ignores comments, blank lines and malformed lines', () => {
    const map = parseMailmap(
      [
        '# Ada Lovelace <ada@example.com> <old@example.com>',
        '',
        '   ',
        'not a mapping at all',
        'Broken <no-closing',
        '<> <empty@example.com>',
        `${PROPER} <ada@example.com> <old@example.com>`,
      ].join('\n'),
    );
    expect(map.resolve('x', 'old@example.com')).toEqual({ name: PROPER, email: 'ada@example.com' });
    expect(map.resolve('x', 'empty@example.com')).toEqual({
      name: 'x',
      email: 'empty@example.com',
    });
  });

  test('handles CRLF line endings and trailing text after the last address', () => {
    const map = parseMailmap(`${PROPER} <ada@example.com> <old@example.com> # renamed\r\n`);
    expect(map.resolve('x', 'old@example.com')).toEqual({ name: PROPER, email: 'ada@example.com' });
  });

  test('empty text maps nothing', () => {
    expect(parseMailmap('').resolve('A', 'a@example.com')).toEqual({
      name: 'A',
      email: 'a@example.com',
    });
  });

  test('later email-only lines refine earlier ones field by field', () => {
    const map = parseMailmap(
      ['New Name <old@example.com>', '<new@example.com> <old@example.com>'].join('\n'),
    );
    expect(map.resolve('x', 'old@example.com')).toEqual({
      name: 'New Name',
      email: 'new@example.com',
    });
  });

  test('a later line for the same name-specific key replaces the earlier one', () => {
    const map = parseMailmap(
      ['A <a@example.com> Old <old@example.com>', 'B <b@example.com> old <old@example.com>'].join(
        '\n',
      ),
    );
    expect(map.resolve('Old', 'old@example.com')).toEqual({ name: 'B', email: 'b@example.com' });
  });

  test('a name-specific entry wins over the email-only entry', () => {
    const map = parseMailmap(
      [
        'General <general@example.com> <old@example.com>',
        'Special <special@example.com> Old <old@example.com>',
      ].join('\n'),
    );
    expect(map.resolve('Old', 'old@example.com').email).toBe('special@example.com');
    expect(map.resolve('Other', 'old@example.com').email).toBe('general@example.com');
  });

  test('names are trimmed', () => {
    const map = parseMailmap(`   ${PROPER}   <ada@example.com>   <  old@example.com >`);
    expect(map.resolve('x', 'old@example.com')).toEqual({ name: PROPER, email: 'ada@example.com' });
  });
});
