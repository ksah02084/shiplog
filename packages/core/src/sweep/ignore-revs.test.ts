import { expect, test } from 'vitest';
import { parseIgnoreRevs } from './ignore-revs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(64);

test('reads full shas, skipping comments, blanks and malformed lines', () => {
  const text = `# formatting\r\n${A}\n\n  ${B.toUpperCase()}  # trailing comment\nabc1234\nnot-a-sha\n${A}\n`;
  expect([...parseIgnoreRevs(text)]).toEqual([A, B]);
});

test('empty file yields an empty set', () => {
  expect(parseIgnoreRevs('').size).toBe(0);
});
