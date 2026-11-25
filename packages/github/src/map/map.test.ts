import { describe, expect, test } from 'vitest';
import type { PullRequestNode, ReviewNode } from '../queries/pull-requests';
import type { Actor } from '../queries/shared';
import type { PrReview } from '../types';
import { mapActor } from './actor';
import { computeFirstResponse } from './first-response';
import { BODY_EXCERPT_LIMIT, bodyExcerpt, mapPullRequest } from './pull-request';
import { mapReview } from './review';

const user = (id: number, login: string, over: Partial<Actor> = {}): Actor => ({
  __typename: 'User',
  login,
  databaseId: id,
  name: null,
  avatarUrl: `https://avatars.example/${id}`,
  ...over,
});

const at = (iso: string) => new Date(iso);

describe('mapActor', () => {
  test('maps a user', () => {
    expect(mapActor(user(1, 'ada', { name: ' Ada Lovelace ' }))).toEqual({
      id: 1,
      login: 'ada',
      isBot: false,
      name: 'Ada Lovelace',
      avatarUrl: 'https://avatars.example/1',
    });
  });

  test('a null author (deleted account) is null', () => {
    expect(mapActor(null)).toBeNull();
    expect(mapActor(undefined)).toBeNull();
  });

  test('the ghost placeholder is null', () => {
    expect(mapActor(user(10137, 'ghost', { name: 'Deleted user' }))).toBeNull();
  });

  test('an actor without a numeric id is null', () => {
    expect(mapActor({ __typename: 'EnterpriseUserAccount', login: 'corp' })).toBeNull();
  });

  test('Bot typename is a bot even without a bot-like login', () => {
    expect(mapActor(user(7, 'helper', { __typename: 'Bot' }))?.isBot).toBe(true);
  });

  test('known bot logins are bots', () => {
    expect(mapActor(user(8, 'dependabot', { __typename: 'Bot' }))?.isBot).toBe(true);
    expect(mapActor(user(9, 'renovate'))?.isBot).toBe(true);
  });

  test('mannequins and organizations map without crashing', () => {
    expect(mapActor(user(20, 'imported', { __typename: 'Mannequin' }))).toMatchObject({
      id: 20,
      isBot: false,
    });
    expect(
      mapActor(user(21, 'acme-inc', { __typename: 'Organization', name: 'Acme' })),
    ).toMatchObject({
      id: 21,
      name: 'Acme',
      isBot: false,
    });
  });

  test('an empty profile name is null', () => {
    expect(mapActor(user(1, 'ada', { name: '  ' }))?.name).toBeNull();
  });
});

const reviewNode = (over: Partial<ReviewNode> = {}): ReviewNode => ({
  databaseId: 1,
  state: 'COMMENTED',
  submittedAt: at('2025-01-02T00:00:00Z'),
  body: '',
  author: user(2, 'grace'),
  comments: { totalCount: 0 },
  ...over,
});

describe('mapReview', () => {
  test('pending reviews are not stored', () => {
    expect(mapReview(reviewNode({ state: 'PENDING', submittedAt: null }))).toBeNull();
    expect(mapReview(reviewNode({ submittedAt: null }))).toBeNull();
  });

  test('maps state, inline comments and substance', () => {
    expect(mapReview(reviewNode({ state: 'CHANGES_REQUESTED' }))).toMatchObject({
      state: 'changes_requested',
      isSubstantive: true,
    });
    expect(mapReview(reviewNode({ state: 'APPROVED', body: 'LGTM' }))).toMatchObject({
      state: 'approved',
      isSubstantive: false,
      bodyLength: 4,
    });
    expect(mapReview(reviewNode({ comments: { totalCount: 3 } }))).toMatchObject({
      inlineCommentCount: 3,
      isSubstantive: true,
    });
  });

  test('a review by a deleted account keeps a null reviewer', () => {
    expect(mapReview(reviewNode({ author: null }))?.reviewer).toBeNull();
  });
});

const review = (actor: PrReview['reviewer'], iso: string): PrReview => ({
  ghId: 1,
  reviewer: actor,
  state: 'commented',
  submittedAt: at(iso),
  inlineCommentCount: 0,
  bodyLength: 0,
  isSubstantive: false,
});
const person = (id: number, over: { isBot?: boolean } = {}) => ({
  id,
  login: `u${id}`,
  isBot: over.isBot ?? false,
  name: null,
  avatarUrl: null,
});

describe('computeFirstResponse', () => {
  const author = person(1);

  test('picks the earliest review or comment from someone else', () => {
    const result = computeFirstResponse(
      author,
      [review(person(2), '2025-01-03T00:00:00Z')],
      [{ createdAt: at('2025-01-02T00:00:00Z'), author: person(3) }],
    );
    expect(result).toEqual({ at: at('2025-01-02T00:00:00Z'), actor: person(3) });
  });

  test('ignores the author, bots and deleted accounts', () => {
    const result = computeFirstResponse(
      author,
      [review(author, '2025-01-01T00:00:00Z'), review(null, '2025-01-01T01:00:00Z')],
      [
        { createdAt: at('2025-01-01T02:00:00Z'), author: person(9, { isBot: true }) },
        { createdAt: at('2025-01-05T00:00:00Z'), author: person(4) },
      ],
    );
    expect(result?.actor.id).toBe(4);
  });

  test('is null when nobody else responded', () => {
    expect(computeFirstResponse(author, [], [])).toBeNull();
    expect(computeFirstResponse(author, [review(author, '2025-01-01T00:00:00Z')], [])).toBeNull();
  });

  test('a deleted author does not exclude anyone', () => {
    expect(
      computeFirstResponse(null, [review(person(2), '2025-01-01T00:00:00Z')], [])?.actor.id,
    ).toBe(2);
  });
});

describe('bodyExcerpt', () => {
  test('empty bodies are null', () => {
    expect(bodyExcerpt(null)).toBeNull();
    expect(bodyExcerpt('')).toBeNull();
  });

  test('strips NUL and cuts at 16 KB without splitting a surrogate pair', () => {
    expect(bodyExcerpt('a\0b')).toBe('ab');
    const body = `${'x'.repeat(BODY_EXCERPT_LIMIT - 1)}😀tail`;
    const excerpt = bodyExcerpt(body) ?? '';
    expect(excerpt).toBe('x'.repeat(BODY_EXCERPT_LIMIT - 1));
    expect(bodyExcerpt('y'.repeat(BODY_EXCERPT_LIMIT + 5))).toHaveLength(BODY_EXCERPT_LIMIT);
  });
});

describe('mapPullRequest', () => {
  const node: PullRequestNode = {
    id: 'PR_1',
    databaseId: 100,
    number: 7,
    title: 'feat: add things',
    body: 'text',
    state: 'MERGED',
    isDraft: false,
    author: user(1, 'ada'),
    mergedBy: user(2, 'grace'),
    createdAt: at('2025-01-01T00:00:00Z'),
    updatedAt: at('2025-01-03T00:00:00Z'),
    mergedAt: at('2025-01-03T00:00:00Z'),
    closedAt: at('2025-01-03T00:00:00Z'),
    mergeCommit: { oid: 'abc' },
    baseRefName: 'main',
    additions: 10,
    deletions: 2,
    changedFiles: 3,
    labels: [{ name: 'Bug' }, { name: 'Needs Review' }],
    closingIssuesReferences: [
      { id: 'I_1', number: 11, repository: { nameWithOwner: 'Acme/Widgets' } },
      { id: 'I_2', number: 12, repository: { nameWithOwner: 'other/repo' } },
    ],
    comments: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [{ createdAt: at('2025-01-01T12:00:00Z'), author: user(3, 'linus') }],
    },
    reviews: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        reviewNode({ state: 'PENDING', submittedAt: null }),
        reviewNode({ databaseId: 9, state: 'APPROVED' }),
      ],
    },
  };

  test('maps fields, lowercases labels, keeps same-repository issues only', () => {
    const item = mapPullRequest(node, 'acme/widgets');
    expect(item).toMatchObject({
      ghId: 100,
      nodeId: 'PR_1',
      number: 7,
      state: 'merged',
      mergeCommitSha: 'abc',
      baseRef: 'main',
      labels: ['bug', 'needs review'],
      closingIssues: [{ number: 11, nodeId: 'I_1' }],
      author: { id: 1, login: 'ada' },
      mergedBy: { id: 2 },
    });
    expect(item.reviews.map((r) => r.ghId)).toEqual([9]);
    expect(item.firstResponse?.actor.id).toBe(3);
  });

  test('a deleted author and a missing merge commit map to null', () => {
    const item = mapPullRequest(
      { ...node, author: null, mergedBy: null, mergeCommit: null, state: 'CLOSED', mergedAt: null },
      'acme/widgets',
    );
    expect(item).toMatchObject({
      author: null,
      mergedBy: null,
      mergeCommitSha: null,
      state: 'closed',
    });
  });
});
