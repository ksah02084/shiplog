import { describe, expect, test } from 'vitest';
import { countLines, countNewlines } from './head-blobs';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('countLines', () => {
  test.each([
    ['', 0],
    ['\n', 1],
    ['a', 1],
    ['a\n', 1],
    ['a\nb', 2],
    ['a\nb\n', 2],
    ['\n\n\n', 3],
  ])('%j has %i lines', (text, expected) => {
    expect(countLines(bytes(text))).toBe(expected);
  });

  test('countNewlines counts every LF across the buffer', () => {
    expect(countNewlines(bytes('a\nb\nc\n'))).toBe(3);
    expect(countNewlines(Uint8Array.from([10, 0, 10]))).toBe(2);
    expect(countNewlines(new Uint8Array(0))).toBe(0);
  });
});
