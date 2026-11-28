import { describe, expect, test } from 'vitest';
import type { PersonNarrativeDraft } from '../schemas/person-narrative';
import { validateCitations } from './citations';

const credited = new Set([1, 2, 3]);

const draft = (over: Partial<PersonNarrativeDraft> = {}): PersonNarrativeDraft => ({
  headline: { text: 'Built the importer', prs: [1] },
  themes: [{ title: 'Importing', description: 'Work on #2 and #3.', prs: [2, 3] }],
  notable: [{ claim: 'Fixed a crash in #1', prs: [1] }],
  ...over,
});

describe('validateCitations', () => {
  test('keeps claims that cite credited PRs and mention only cited numbers', () => {
    const result = validateCitations(draft(), credited);
    expect(result).toMatchObject({ claimsTotal: 3, claimsDropped: 0 });
    expect(result.narrative?.headline).toEqual({ text: 'Built the importer', prs: [1] });
    expect(result.narrative?.themes).toHaveLength(1);
  });

  test('drops a claim with an empty prs list', () => {
    const result = validateCitations(
      draft({ notable: [{ claim: 'Did things', prs: [] }] }),
      credited,
    );
    expect(result.narrative?.notable).toEqual([]);
    expect(result).toMatchObject({ claimsTotal: 3, claimsDropped: 1 });
  });

  test('drops a claim citing a PR the person is not credited with', () => {
    const result = validateCitations(
      draft({ themes: [{ title: 'T', description: 'D', prs: [2, 999] }] }),
      credited,
    );
    expect(result.narrative?.themes).toEqual([]);
    expect(result.claimsDropped).toBe(1);
  });

  test('drops a claim whose text mentions #N outside its own prs, in any text field', () => {
    const outside = validateCitations(
      draft({
        headline: { text: 'Built it, see #2', prs: [1] },
        themes: [{ title: 'About #3', description: 'x', prs: [2] }],
        notable: [{ claim: 'Fixed #999', prs: [1] }],
      }),
      credited,
    );
    // #2 and #3 are credited but not cited by those very claims.
    expect(outside.narrative).toBeNull();
    expect(outside.claimsDropped).toBe(3);
  });

  test('a mention of a cited number is fine, and leading zeros read as the number', () => {
    const result = validateCitations(
      draft({ notable: [{ claim: 'Fixed #001 and #1', prs: [1] }] }),
      credited,
    );
    expect(result.claimsDropped).toBe(0);
  });

  test('without a headline the themes stay', () => {
    const result = validateCitations(draft({ headline: { text: 'x', prs: [] } }), credited);
    expect(result.narrative?.headline).toBeNull();
    expect(result.narrative?.themes).toHaveLength(1);
    expect(result.claimsDropped).toBe(1);
  });

  test('when every claim is dropped there is no narrative, and the counts say so', () => {
    const result = validateCitations(
      {
        headline: { text: 'a', prs: [999] },
        themes: [{ title: 't', description: 'd', prs: [] }],
        notable: [{ claim: 'c #5', prs: [1] }],
      },
      credited,
    );
    expect(result).toEqual({ narrative: null, claimsTotal: 3, claimsDropped: 3 });
  });

  test('duplicate citations are collapsed', () => {
    const result = validateCitations(draft({ headline: { text: 'ok', prs: [1, 1, 2] } }), credited);
    expect(result.narrative?.headline?.prs).toEqual([1, 2]);
  });

  test('a person with no credited PRs keeps nothing', () => {
    expect(validateCitations(draft(), new Set()).narrative).toBeNull();
  });

  test.each([
    ['PR 999', 'Fixed PR 999'],
    ['PR #999', 'Fixed pr #999 too'],
    ['a /pull/ link', 'See https://github.com/acme/widgets/pull/999'],
    ['a fullwidth hash', 'Fixed ＃999'],
    ['fullwidth digits', 'Fixed #９９９'],
    ['Arabic-Indic digits', 'Fixed #٩٩٩'],
    ['Devanagari digits', 'Fixed #९९९'],
    ['mathematical digits', 'Fixed #𝟗𝟗𝟗'],
  ])('a mention of an uncited PR written as %s drops the claim', (_label, text) => {
    const result = validateCitations(
      draft({ notable: [{ claim: text, prs: [1] }] }),
      new Set([1, 2, 3, 999]),
    );
    expect(result.narrative?.notable).toEqual([]);
    expect(result.claimsDropped).toBe(1);
  });

  test('exotic mentions of a cited PR are accepted', () => {
    const cited = ['Fixed ＃1', 'Fixed #１', 'Fixed #١', 'Fixed PR 1', 'See /pull/1'];
    for (const claim of cited) {
      const result = validateCitations(draft({ notable: [{ claim, prs: [1] }] }), credited);
      expect(result.claimsDropped, claim).toBe(0);
    }
  });

  test('C#7 is a known false positive: the claim is dropped, the safe direction', () => {
    const result = validateCitations(
      draft({ notable: [{ claim: 'Ported to C#7', prs: [1] }] }),
      credited,
    );
    expect(result.narrative?.notable).toEqual([]);
  });
});
