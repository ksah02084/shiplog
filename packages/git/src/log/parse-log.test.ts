import { type AppError, isAppError, type RawCommit } from '@shiplog/core';
import { describe, expect, it } from 'vitest';
import { parseLogStream } from './parse-log';

const RS = '\x1e';
const US = '\x1f';
const FS = '\x1c';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

interface HeaderFields {
  sha: string;
  parents?: string;
  author?: string;
  subject?: string;
  trailers?: string[];
}

/** One header (without the terminating NUL) in the shape produced by LOG_FORMAT. */
function header(f: HeaderFields): string {
  return [
    `${RS}${f.sha}`,
    f.parents ?? '',
    f.author ?? 'Ada',
    'ada@example.com',
    '2024-01-02T03:04:05+00:00',
    'Bob',
    'bob@example.com',
    '2024-01-02T05:04:05+02:00',
    f.subject ?? 'subject',
    (f.trailers ?? []).join(FS),
  ].join('\0');
}

async function parse(output: string | Buffer, chunkSize = Number.POSITIVE_INFINITY) {
  const bytes = typeof output === 'string' ? Buffer.from(output) : output;
  async function* chunked(): AsyncGenerator<Buffer> {
    for (let i = 0; i < bytes.length; i += Math.min(chunkSize, bytes.length)) {
      yield bytes.subarray(i, i + chunkSize);
    }
  }
  const commits: RawCommit[] = [];
  for await (const commit of parseLogStream(chunked())) commits.push(commit);
  return commits;
}

async function parseError(output: string | Buffer): Promise<AppError> {
  try {
    await parse(output);
  } catch (error) {
    if (isAppError(error, 'GIT_PARSE_ERROR')) return error;
    throw error;
  }
  throw new Error('expected GIT_PARSE_ERROR');
}

// Recorded from `git log --no-merges -M -C -z --numstat` (shas shortened to 40 hex digits).
const RECORDED =
  `${header({ sha: SHA_A, parents: SHA_B, subject: 'empty' })}\0` +
  `${header({ sha: SHA_B, parents: SHA_C, subject: 'second', trailers: ['Z <z@x>', 'Y <y@x>'] })}\0` +
  '\n1\t0\tbin.dat\0' +
  '1\t0\t\0f 1.txt\0f2.txt\0' +
  `${header({ sha: SHA_C, subject: 'root' })}\0` +
  '\n2\t0\tf 1.txt\0' +
  '1\t0\té.txt\0';

describe('parseLogStream', () => {
  it('parses a recorded log: empty commit, rename, co-authors, root commit', async () => {
    const commits = await parse(RECORDED);
    expect(commits.map((c) => c.sha)).toEqual([SHA_A, SHA_B, SHA_C]);
    expect(commits[0]).toMatchObject({ parents: [SHA_B], subject: 'empty', files: [] });
    expect(commits[1]?.coAuthorTrailers).toEqual(['Z <z@x>', 'Y <y@x>']);
    expect(commits[1]?.files).toEqual([
      { path: 'bin.dat', oldPath: null, additions: 1, deletions: 0 },
      { path: 'f2.txt', oldPath: 'f 1.txt', additions: 1, deletions: 0 },
    ]);
    expect(commits[2]?.parents).toEqual([]);
    expect(commits[2]?.files.map((f) => f.path)).toEqual(['f 1.txt', 'é.txt']);
  });

  it('produces identical results for any chunking, even one byte at a time', async () => {
    const whole = await parse(RECORDED);
    expect(await parse(RECORDED, 1)).toEqual(whole);
    expect(await parse(RECORDED, 7)).toEqual(whole);
  });

  it('maps header fields to a RawCommit', async () => {
    const [commit] = await parse(`${header({ sha: SHA_A, parents: `${SHA_B} ${SHA_C}` })}\0`);
    expect(commit).toEqual({
      sha: SHA_A,
      parents: [SHA_B, SHA_C],
      authorName: 'Ada',
      authorEmail: 'ada@example.com',
      authoredAt: new Date('2024-01-02T03:04:05Z'),
      committerName: 'Bob',
      committerEmail: 'bob@example.com',
      committedAt: new Date('2024-01-02T03:04:05Z'),
      subject: 'subject',
      coAuthorTrailers: [],
      files: [],
    });
  });

  it('reports binary files as null counts', async () => {
    const [commit] = await parse(
      `${header({ sha: SHA_A })}\0\n-\t-\tlogo.png\0-\t-\t\0old.png\0new.png\0`,
    );
    expect(commit?.files).toEqual([
      { path: 'logo.png', oldPath: null, additions: null, deletions: null },
      { path: 'new.png', oldPath: 'old.png', additions: null, deletions: null },
    ]);
  });

  it('keeps paths with newlines, tabs, record separators and numstat lookalikes intact', async () => {
    const paths = ['new\nline.txt', 'tab\tname.txt', `rs${RS}x.txt`, '1\t2\tfake.txt', '-dash.txt'];
    const entries = paths.map((p) => `3\t1\t${p}\0`).join('');
    const rename = `0\t0\t\0${RS}old\n.txt\0${RS}new\n.txt\0`;
    const [commit] = await parse(`${header({ sha: SHA_A })}\0\n${entries}${rename}`, 3);
    expect(commit?.files.map((f) => f.path)).toEqual([...paths, `${RS}new\n.txt`]);
    expect(commit?.files.at(-1)?.oldPath).toBe(`${RS}old\n.txt`);
  });

  it('is not confused by 0x1e and 0x1f inside author, subject and trailers', async () => {
    const evil = `a${RS}b${US}c${RS}${US}`;
    const text =
      `${header({ sha: SHA_A, author: evil, subject: `${RS}${SHA_B}${US}x`, trailers: [`E${US}${RS} <e@x>`] })}\0\n1\t0\tf\0` +
      `${header({ sha: SHA_B, subject: 'next' })}\0`;
    const commits = await parse(text, 5);
    expect(commits.map((c) => c.sha)).toEqual([SHA_A, SHA_B]);
    expect(commits[0]).toMatchObject({
      authorName: evil,
      subject: `${RS}${SHA_B}${US}x`,
      coAuthorTrailers: [`E${US}${RS} <e@x>`],
    });
    expect(commits[0]?.files).toHaveLength(1);
  });

  it('parses a subject longer than 64 KB split over many chunks', async () => {
    const subject = 'x'.repeat(150_000);
    const text = `${header({ sha: SHA_A, subject })}\0\n1\t0\tf\0${header({ sha: SHA_B })}\0`;
    for (const chunkSize of [4096, 65_536, 1]) {
      const commits = await parse(text, chunkSize === 1 ? 20_000 : chunkSize);
      expect(commits[0]?.subject).toBe(subject);
      expect(commits[1]?.sha).toBe(SHA_B);
    }
  });

  it('decodes multi-byte characters and replaces invalid UTF-8 in names', async () => {
    const [before, after] = header({ sha: SHA_A, author: 'Jos|' }).split('|');
    // 0xE9 is Latin-1 'é' and is not valid UTF-8 on its own.
    const latin1 = Buffer.concat([
      Buffer.from(before ?? ''),
      Buffer.from([0xe9]),
      Buffer.from(after ?? ''),
      Buffer.from('\0'),
    ]);
    const [commit] = await parse(latin1, 2);
    expect(commit?.authorName).toBe('Jos�');
    const [utf8] = await parse(`${header({ sha: SHA_A, author: 'José' })}\0`, 1);
    expect(utf8?.authorName).toBe('José');
  });

  it('escapes paths that are not valid UTF-8 and flags the change', async () => {
    const entry = (name: number[]) =>
      Buffer.concat([Buffer.from('1\t0\tcaf'), Buffer.from(name), Buffer.from('.txt\0')]);
    const output = Buffer.concat([
      Buffer.from(`${header({ sha: SHA_A })}\0\n`),
      entry([0xe9]),
      entry([0xe8]),
      Buffer.from('1\t0\tplain.txt\0'),
      Buffer.from('1\t0\t\0caf'),
      Buffer.from([0xe9]),
      Buffer.from('\0new.txt\0'),
    ]);
    const [commit] = await parse(output, 3);
    expect(commit?.files).toEqual([
      { path: 'caf\\351.txt', oldPath: null, additions: 1, deletions: 0, pathEncoding: 'escaped' },
      { path: 'caf\\350.txt', oldPath: null, additions: 1, deletions: 0, pathEncoding: 'escaped' },
      { path: 'plain.txt', oldPath: null, additions: 1, deletions: 0 },
      {
        path: 'new.txt',
        oldPath: 'caf\\351',
        additions: 1,
        deletions: 0,
        pathEncoding: 'escaped',
      },
    ]);
  });

  it('drops empty and blank trailer values', async () => {
    const [commit] = await parse(
      `${header({ sha: SHA_A, trailers: ['A <a@x>', '  ', ' B <b@x> '] })}\0`,
    );
    expect(commit?.coAuthorTrailers).toEqual(['A <a@x>', 'B <b@x>']);
  });

  it('yields nothing for empty output', async () => {
    expect(await parse('')).toEqual([]);
  });

  describe('malformed input raises GIT_PARSE_ERROR', () => {
    it('output that does not start with a commit', async () => {
      expect((await parseError('1\t0\tfile\0')).message).toContain('does not start');
    });

    it('a header cut off before all fields arrived', async () => {
      expect((await parseError(`${RS}${SHA_A}\0${SHA_B}\0Ada\0`)).message).toContain(
        'truncated commit header',
      );
    });

    it('an invalid sha', async () => {
      expect((await parseError(`${header({ sha: 'xyz' })}\0`)).message).toContain(
        'invalid commit sha',
      );
    });

    it('an invalid date', async () => {
      const bad = header({ sha: SHA_A }).replace('2024-01-02T03:04:05+00:00', 'yesterday');
      expect((await parseError(`${bad}\0`)).message).toContain('invalid commit date');
    });

    it('a malformed numstat entry', async () => {
      const error = await parseError(`${header({ sha: SHA_A })}\0\nnot-numstat\0`);
      expect(error.message).toContain('malformed numstat');
      expect(error.details).toEqual({ sha: SHA_A });
    });

    it('a rename cut off after the old path', async () => {
      expect((await parseError(`${header({ sha: SHA_A })}\0\n1\t1\t\0old\0`)).message).toContain(
        'truncated rename',
      );
    });
  });
});
