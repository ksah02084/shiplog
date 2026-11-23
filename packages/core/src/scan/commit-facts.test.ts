import { describe, expect, test } from 'vitest';
import { parseGitattributes } from '../classify';
import { parsePrSuffix } from '../history';
import type { RawCommit } from '../types';
import { hmacEmail } from '../util';
import {
  buildCommitFacts,
  type CommitFactsContext,
  reclassifyCommit,
  SUBJECT_MAX_CHARS,
} from './commit-facts';

const KEY = 'commit-facts-test-key-commit-facts-test';
const SHA = 'a'.repeat(40);

const ctx = (over: Partial<CommitFactsContext> = {}): CommitFactsContext => ({
  hmacKey: KEY,
  classify: { attributes: parseGitattributes(''), generatedPaths: new Set() },
  binaryPaths: new Set(),
  ignoreRevs: new Set(),
  ...over,
});

function commit(over: Partial<RawCommit> = {}): RawCommit {
  return {
    sha: SHA,
    parents: [],
    authorName: 'Ada Lovelace',
    authorEmail: 'Ada@Example.com',
    authoredAt: new Date('2024-01-01T00:00:00Z'),
    committerName: 'Bot',
    committerEmail: 'bot@example.com',
    committedAt: new Date('2024-01-02T00:00:00Z'),
    subject: 'feat(core): add thing',
    coAuthorTrailers: [],
    files: [{ path: 'src/a.ts', oldPath: null, additions: 3, deletions: 1 }],
    ...over,
  };
}

describe('buildCommitFacts', () => {
  test('stores HMACs instead of emails and parses the conventional subject', () => {
    const facts = buildCommitFacts(commit(), ctx());
    expect(facts.authorEmailHmac).toBe(hmacEmail(KEY, 'ada@example.com'));
    expect(facts.committerEmailHmac).toBe(hmacEmail(KEY, 'bot@example.com'));
    expect(facts).toMatchObject({
      convType: 'feat',
      convScope: 'core',
      filesChanged: 1,
      additionsRaw: 3,
      deletionsRaw: 1,
      isSweep: false,
      sweepReason: null,
    });
    expect(JSON.stringify(facts)).not.toContain('@');
  });

  test('credits distinct co-authors once and never the author twice', () => {
    const facts = buildCommitFacts(
      commit({
        coAuthorTrailers: [
          'Bob <bob@example.com>',
          'Bob Again <BOB@example.com>',
          'Ada <ada@example.com>',
          'garbage',
        ],
      }),
      ctx(),
    );
    expect(facts.authors.map((a) => [a.role, a.name])).toEqual([
      ['author', 'Ada Lovelace'],
      ['coauthor', 'Bob'],
    ]);
  });

  test('classifies paths, marks binary numstat, outliers and generated HEAD paths', () => {
    const facts = buildCommitFacts(
      commit({
        files: [
          { path: 'src/a.ts', oldPath: null, additions: 6000, deletions: 0 },
          { path: 'assets/x.dat2', oldPath: null, additions: null, deletions: null },
          { path: 'src/gen.ts', oldPath: null, additions: 2, deletions: 0 },
          { path: 'src/nul.ts', oldPath: null, additions: 2, deletions: 0 },
          { path: 'src/a.ts', oldPath: null, additions: 1, deletions: 1 },
        ],
      }),
      ctx({
        classify: { attributes: parseGitattributes(''), generatedPaths: new Set(['src/gen.ts']) },
        binaryPaths: new Set(['src/nul.ts']),
      }),
    );
    expect(facts.files.map((f) => [f.path, f.fileClass, f.isOutlier])).toEqual([
      ['src/a.ts', 'source', true],
      ['assets/x.dat2', 'binary', false],
      ['src/gen.ts', 'generated', false],
      ['src/nul.ts', 'binary', false],
    ]);
    expect(facts.additionsRaw).toBe(6004);
  });

  test('flags sweeps from the ignore-revs set', () => {
    const facts = buildCommitFacts(commit(), ctx({ ignoreRevs: new Set([SHA]) }));
    expect(facts).toMatchObject({ isSweep: true, sweepReason: 'blame_ignore_revs' });
  });

  test('truncates long subjects without splitting a surrogate pair', () => {
    const subject = `${'x'.repeat(SUBJECT_MAX_CHARS - 1)}😀tail`;
    const facts = buildCommitFacts(commit({ subject }), ctx());
    expect(facts.subject).toBe('x'.repeat(SUBJECT_MAX_CHARS - 1));
    expect(
      buildCommitFacts(commit({ subject: 'x'.repeat(SUBJECT_MAX_CHARS) }), ctx()).subject,
    ).toHaveLength(SUBJECT_MAX_CHARS);
  });

  test('keeps a trailing (#N) when a long subject is truncated', () => {
    const subject = `feat: ${'y'.repeat(400)} (#1234)`;
    const facts = buildCommitFacts(commit({ subject }), ctx());
    expect(facts.subject).toHaveLength(SUBJECT_MAX_CHARS);
    expect(facts.subject.endsWith('… (#1234)')).toBe(true);
    expect(parsePrSuffix(facts.subject)).toBe(1234);
    expect(facts.convType).toBe('feat');
  });

  test('clamps line sums to the integer column range', () => {
    const facts = buildCommitFacts(
      commit({
        files: [
          { path: 'a.txt', oldPath: null, additions: 2_000_000_000, deletions: 0 },
          { path: 'b.txt', oldPath: null, additions: 2_000_000_000, deletions: 0 },
        ],
      }),
      ctx(),
    );
    expect(facts.additionsRaw).toBe(2_147_483_647);
  });
});

describe('reclassifyCommit', () => {
  const many = (count: number): RawCommit['files'] =>
    Array.from({ length: count }, (_, i) => ({
      path: `src/f${String(i).padStart(2, '0')}.ts`,
      oldPath: null,
      additions: 3,
      deletions: 3,
    }));

  const stored = (facts: ReturnType<typeof buildCommitFacts>) => ({
    sha: facts.sha,
    subject: facts.subject,
    files: facts.files,
  });

  test('a scan under one context followed by a reclassification equals a scan under the other', () => {
    const raw = commit({
      subject: 'style: reformat with prettier',
      files: [
        ...many(24),
        { path: 'dist/app.js', oldPath: null, additions: 9, deletions: 0 },
        { path: 'src/api.ts', oldPath: 'src/old.ts', additions: 6000, deletions: 1 },
        { path: 'assets/logo.dat', oldPath: null, additions: null, deletions: null },
      ],
    });
    const contexts = [
      ctx(),
      ctx({
        classify: {
          attributes: parseGitattributes('src/api.ts linguist-generated\n'),
          generatedPaths: new Set(),
        },
      }),
      ctx({
        classify: { attributes: parseGitattributes(''), generatedPaths: new Set(['src/f00.ts']) },
      }),
      ctx({ binaryPaths: new Set(['src/f01.ts']) }),
      ctx({ ignoreRevs: new Set([SHA]) }),
    ];
    for (const from of contexts) {
      for (const to of contexts) {
        const before = buildCommitFacts(raw, from);
        const after = reclassifyCommit(stored(before), to);
        const direct = buildCommitFacts(raw, to);
        expect(after.isSweep).toBe(direct.isSweep);
        expect(after.sweepReason).toBe(direct.sweepReason);
        expect(after.files).toEqual(
          direct.files.map(({ path, fileClass, isOutlier }) => ({ path, fileClass, isOutlier })),
        );
      }
    }
  });

  test('flags a sweep once the ignore list names the commit, and clears it when it no longer does', () => {
    const raw = commit({ files: many(2) });
    const plain = buildCommitFacts(raw, ctx());
    expect(plain.isSweep).toBe(false);
    const listed = reclassifyCommit(stored(plain), ctx({ ignoreRevs: new Set([SHA]) }));
    expect(listed).toMatchObject({ isSweep: true, sweepReason: 'blame_ignore_revs' });
    const unlisted = reclassifyCommit({ ...stored(plain), files: stored(plain).files }, ctx());
    expect(unlisted).toMatchObject({ isSweep: false, sweepReason: null });
  });

  test('a long subject keeps its sweep verdict between scan and reclassification', () => {
    const subject = `${'x'.repeat(SUBJECT_MAX_CHARS + 20)} reformat`;
    const raw = commit({ subject, files: many(25) });
    const facts = buildCommitFacts(raw, ctx());
    expect(reclassifyCommit(stored(facts), ctx()).isSweep).toBe(facts.isSweep);
  });
});
