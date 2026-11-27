import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

// The image renderer reads TTF, OTF and WOFF but not WOFF2: the bundled image fonts must be TTF.
const DIR = new URL('../../assets/fonts/', import.meta.url);
const TTF_MAGIC = [0x00, 0x01, 0x00, 0x00];

describe('the fonts of the generated images', () => {
  const files = readdirSync(DIR).filter((name) => name.endsWith('.ttf'));

  test('are static TTF files for both families, both weights, Latin and Latin Extended', () => {
    expect(files.sort()).toEqual([
      'inter-latin-400.ttf',
      'inter-latin-600.ttf',
      'inter-latin-ext-400.ttf',
      'inter-latin-ext-600.ttf',
      'jetbrains-mono-latin-400.ttf',
      'jetbrains-mono-latin-600.ttf',
    ]);
  });

  test.each(files)('%s starts with the TrueType signature (not WOFF2)', (file) => {
    const head = [...readFileSync(new URL(file, DIR)).subarray(0, 4)];
    expect(head).toEqual(TTF_MAGIC);
  });

  test('come with their licenses', () => {
    const names = readdirSync(DIR);
    expect(names).toContain('OFL-Inter.txt');
    expect(names).toContain('OFL-JetBrainsMono.txt');
  });
});
