export type ReviewState = 'approved' | 'changes_requested' | 'commented' | 'dismissed';

export interface ReviewInput {
  state: ReviewState;
  /** Number of inline (diff) comments submitted with the review. */
  inlineCommentCount: number;
  body: string;
}

// METRICS §5.1
const MIN_SUBSTANTIVE_BODY_LENGTH = 20;
const TRIVIAL_APPROVAL_RE =
  /^(lgtm|looks good( to me)?|ship ?it|approved?|nice|thanks!?|👍|:\+1:)[.! ]*$/i;

/** Review text with quoted (`>`) lines removed, trimmed (METRICS §5.1). */
export function reviewBodyText(body: string): string {
  return body
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n')
    .trim();
}

/** Length of `reviewBodyText`, in UTF-16 code units. Stored as `pr_reviews.body_length`. */
export function reviewBodyLength(body: string): number {
  return reviewBodyText(body).length;
}

/**
 * Whether a review submission is substantive: it requests changes, carries inline comments, or has
 * a body of at least 20 characters that is not a trivial approval (METRICS §5.1).
 */
export function isSubstantiveReview(review: ReviewInput): boolean {
  if (review.state === 'changes_requested' || review.inlineCommentCount >= 1) return true;
  const text = reviewBodyText(review.body);
  return text.length >= MIN_SUBSTANTIVE_BODY_LENGTH && !TRIVIAL_APPROVAL_RE.test(text);
}
