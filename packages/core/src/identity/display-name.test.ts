import { describe, expect, test } from 'vitest';
import { displayNameFor } from './display-name';

const git = (...entries: [string, number][]) =>
  entries.map(([name, commitCount]) => ({ name, commitCount }));

describe('displayNameFor', () => {
  const cases = [
    {
      label: 'GitHub name wins',
      input: { name: 'Ada Lovelace', login: 'ada', gitNames: git(['ada l', 9]) },
      expected: 'Ada Lovelace',
    },
    {
      label: 'login when there is no GitHub name',
      input: { name: null, login: 'ada', gitNames: git(['ada l', 9]) },
      expected: 'ada',
    },
    {
      label: 'blank GitHub name falls through to login',
      input: { name: '  ', login: 'ada', gitNames: git(['ada l', 9]) },
      expected: 'ada',
    },
    {
      label: 'most frequent git name by total commits across aliases',
      input: { gitNames: git(['A', 2], ['B', 3], ['A', 2]) },
      expected: 'A',
    },
    {
      label: 'ties go to the smallest name',
      input: { gitNames: git(['Zed', 2], ['Amy', 2]) },
      expected: 'Amy',
    },
    {
      label: 'blank git names are ignored',
      input: { gitNames: git(['', 50], ['Real', 1]) },
      expected: 'Real',
    },
    { label: 'nothing known', input: { gitNames: [] }, expected: 'Unknown' },
  ];

  test.each(cases)('$label', ({ input, expected }) => {
    expect(displayNameFor(input)).toBe(expected);
  });
});
