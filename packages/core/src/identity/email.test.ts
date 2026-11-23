import { describe, expect, test } from 'vitest';
import { normalizeEmail } from '../util';
import { type Noreply, parseNoreply } from './email';

describe('normalizeEmail', () => {
  test.each([
    ['Ada@Example.COM', 'ada@example.com'],
    ['  ada@example.com\n', 'ada@example.com'],
    ['ada@example.com', 'ada@example.com'],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeEmail(input)).toBe(expected);
  });
});

describe('parseNoreply', () => {
  const cases: [string, string, Noreply | null][] = [
    ['new form', '12345+ada@users.noreply.github.com', { kind: 'new', id: 12345, login: 'ada' }],
    [
      'new form is case-insensitive and trimmed',
      ' 12345+Ada-L@Users.NoReply.GitHub.com ',
      { kind: 'new', id: 12345, login: 'Ada-L' },
    ],
    [
      'login case is preserved',
      '7+MixedCase@users.noreply.github.com',
      { kind: 'new', id: 7, login: 'MixedCase' },
    ],
    [
      'enterprise managed user login with underscore',
      '99+octo_corp@users.noreply.github.com',
      { kind: 'new', id: 99, login: 'octo_corp' },
    ],
    [
      'legacy enterprise login',
      'octo_corp@users.noreply.github.com',
      { kind: 'legacy', login: 'octo_corp' },
    ],
    ['single character login', '5+a@users.noreply.github.com', { kind: 'new', id: 5, login: 'a' }],
    ['trailing hyphen is rejected', '123+ada-@users.noreply.github.com', null],
    ['legacy trailing hyphen is rejected', 'ada-@users.noreply.github.com', null],
    ['leading hyphen is rejected', '123+-ada@users.noreply.github.com', null],
    [
      'new form bot login',
      '49699333+dependabot[bot]@users.noreply.github.com',
      { kind: 'new', id: 49699333, login: 'dependabot[bot]' },
    ],
    ['legacy form', 'ada@users.noreply.github.com', { kind: 'legacy', login: 'ada' }],
    [
      'legacy form with hyphen and digits',
      'ada-l2@users.noreply.github.com',
      { kind: 'legacy', login: 'ada-l2' },
    ],
    [
      'legacy bot',
      'renovate[bot]@users.noreply.github.com',
      { kind: 'legacy', login: 'renovate[bot]' },
    ],
    ['id zero is not a user id', '0+ada@users.noreply.github.com', null],
    ['non-numeric id prefix', 'x+ada@users.noreply.github.com', null],
    ['other domain', '12345+ada@example.com', null],
    ['lookalike domain', 'ada@users.noreply.github.com.evil.test', null],
    ['subdomain lookalike', 'ada@evil.users.noreply.github.com', null],
    ['empty login', '123+@users.noreply.github.com', null],
    ['plain address', 'ada@example.com', null],
    ['empty string', '', null],
  ];

  test.each(cases)('%s', (_label, email, expected) => {
    expect(parseNoreply(email)).toEqual(expected);
  });
});
