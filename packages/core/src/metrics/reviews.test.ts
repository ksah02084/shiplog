import { describe, expect, test } from 'vitest';
import { isSubstantiveReview, reviewBodyLength, reviewBodyText } from './reviews';

const review = (over: Partial<Parameters<typeof isSubstantiveReview>[0]> = {}) => ({
  state: 'commented' as const,
  inlineCommentCount: 0,
  body: '',
  ...over,
});

describe('reviewBodyText', () => {
  test('trims and removes quoted lines', () => {
    expect(reviewBodyText('  > old text\n\nPlease rename this.\r\n> more quote  \n')).toBe(
      'Please rename this.',
    );
  });

  test('keeps a > that is not at the start of a line', () => {
    expect(reviewBodyText('a > b')).toBe('a > b');
  });

  test('length is measured after stripping', () => {
    expect(reviewBodyLength('> quoted\nabc ')).toBe(3);
    expect(reviewBodyLength('')).toBe(0);
  });
});

describe('isSubstantiveReview', () => {
  test('changes requested is substantive even without text', () => {
    expect(isSubstantiveReview(review({ state: 'changes_requested' }))).toBe(true);
  });

  test('an inline comment is substantive', () => {
    expect(isSubstantiveReview(review({ state: 'approved', inlineCommentCount: 1 }))).toBe(true);
  });

  test('a long enough body is substantive', () => {
    expect(isSubstantiveReview(review({ body: 'Consider extracting this helper.' }))).toBe(true);
  });

  test('a short body is not', () => {
    expect(isSubstantiveReview(review({ state: 'approved', body: 'Looks fine' }))).toBe(false);
  });

  test('the length threshold is 20 characters', () => {
    expect(isSubstantiveReview(review({ body: 'a'.repeat(19) }))).toBe(false);
    expect(isSubstantiveReview(review({ body: 'a'.repeat(20) }))).toBe(true);
  });

  test.each(['LGTM', 'looks good to me', 'Ship it', 'approved', 'nice', 'thanks', ':+1:', '👍'])(
    'trivial approval %j is not substantive even when padded past 20 characters',
    (text) => {
      expect(
        isSubstantiveReview(review({ state: 'approved', body: `${text}${'!'.repeat(20)}` })),
      ).toBe(false);
    },
  );

  test('quoted text does not count toward the length', () => {
    const body = '> a long quoted paragraph that should be ignored entirely\nok';
    expect(isSubstantiveReview(review({ body }))).toBe(false);
  });

  test('an approval with an explanation is substantive', () => {
    expect(
      isSubstantiveReview(review({ state: 'approved', body: 'LGTM, nice cleanup of the parser.' })),
    ).toBe(true);
  });
});
