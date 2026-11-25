import { describe, expect, it } from 'vitest';
import { parseIncremental } from './parse-incremental';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(64);

async function* chunks(...parts: (string | Buffer)[]): AsyncGenerator<Buffer> {
  for (const part of parts) yield Buffer.from(part);
}

const meta = (file: string) =>
  `author Ada\nauthor-mail <ada@example.com>\nauthor-time 1\nauthor-tz +0000\ncommitter Ada\n` +
  `committer-mail <ada@example.com>\ncommitter-time 1\ncommitter-tz +0000\nsummary add\n` +
  `filename ${file}\n`;

describe('parseIncremental', () => {
  it('sums the lines per commit across records and orders by sha', async () => {
    const out =
      `${B} 1 1 2\n${meta('f.ts')}` +
      `${A} 1 3 4\n${meta('f.ts')}` +
      // A later record of a known commit carries no metadata, only the filename.
      `${B} 7 7 3\nfilename f.ts\n`;
    expect(await parseIncremental(chunks(out))).toEqual({
      totalLines: 9,
      segments: [
        { commitSha: A, lines: 4 },
        { commitSha: B, lines: 5 },
      ],
    });
  });

  it('handles records split anywhere and previous/boundary lines', async () => {
    const out = `${C} 1 1 5\n${meta('x').replace('filename x\n', '')}previous ${A} old.ts\nboundary\nfilename x\n`;
    const bytes = Buffer.from(out);
    const parts = [bytes.subarray(0, 7), bytes.subarray(7, 100), bytes.subarray(100)];
    expect(await parseIncremental(chunks(...parts))).toEqual({
      totalLines: 5,
      segments: [{ commitSha: C, lines: 5 }],
    });
  });

  it('accepts non-UTF-8 metadata and a summary that looks like a header', async () => {
    const out = Buffer.concat([
      Buffer.from(`${A} 1 1 1\nauthor J`),
      Buffer.from([0xe9]),
      Buffer.from(`\nsummary ${B} 1 1 9\nfilename f\n`),
    ]);
    expect((await parseIncremental(chunks(out))).totalLines).toBe(1);
  });

  it('returns nothing for an empty file', async () => {
    expect(await parseIncremental(chunks(''))).toEqual({ totalLines: 0, segments: [] });
  });

  it.each([
    ['garbage', 'not a header\n'],
    ['a short sha', `${'a'.repeat(39)} 1 1 1\nfilename f\n`],
    ['a truncated record', `${A} 1 1 1\nauthor Ada\n`],
    ['a header without a line count', `${A} 1 1\nfilename f\n`],
  ])('rejects %s', async (_name, text) => {
    await expect(parseIncremental(chunks(text))).rejects.toMatchObject({ code: 'GIT_PARSE_ERROR' });
  });
});
