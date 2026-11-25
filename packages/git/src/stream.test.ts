import { describe, expect, it } from 'vitest';
import { splitBytes, splitStream } from './stream';

async function* chunks(...parts: Buffer[]): AsyncGenerator<Buffer> {
  for (const part of parts) yield part;
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

describe('splitStream', () => {
  it('splits across chunk boundaries and keeps an unterminated tail', async () => {
    const out = await collect(
      splitStream(chunks(Buffer.from('ab\ncd'), Buffer.from('e\nf')), '\n'),
    );
    expect(out).toEqual(['ab', 'cde', 'f']);
  });

  it('keeps empty middle pieces and drops an empty tail', async () => {
    expect(await collect(splitStream(chunks(Buffer.from('a\0\0b\0')), '\0'))).toEqual([
      'a',
      '',
      'b',
    ]);
  });

  it('decodes a multi-byte character split between chunks', async () => {
    const bytes = Buffer.from('é\n', 'utf8');
    const out = await collect(splitStream(chunks(bytes.subarray(0, 1), bytes.subarray(1)), '\n'));
    expect(out).toEqual(['é']);
  });

  it('replaces invalid UTF-8 instead of throwing', async () => {
    const out = await collect(splitStream(chunks(Buffer.from([0x4a, 0xe9, 0x0a])), '\n'));
    expect(out).toEqual(['J�']);
  });

  it('yields nothing for empty input', async () => {
    expect(await collect(splitStream(chunks(), '\n'))).toEqual([]);
  });
});

describe('splitBytes', () => {
  it('returns raw bytes and handles a piece much larger than the chunks', async () => {
    const big = Buffer.alloc(200_000, 0x61);
    const input = Buffer.concat([big, Buffer.from([0x00, 0xff, 0x00])]);
    const pieces: Buffer[] = [];
    for (let i = 0; i < input.length; i += 4096) pieces.push(input.subarray(i, i + 4096));
    const out = await collect(splitBytes(chunks(...pieces), 0x00));
    expect(out.map((b) => b.length)).toEqual([200_000, 1]);
    expect([...(out[1] ?? [])]).toEqual([0xff]);
  });
});
