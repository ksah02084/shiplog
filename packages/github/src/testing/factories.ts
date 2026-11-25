import type { FakeIssue, FakePullRequest, FakeUser } from './fake-github';

const BASE_TIME = Date.UTC(2024, 0, 1);
const HOUR_MS = 3_600_000;

export function fakeUser(id: number, login: string, over: Partial<FakeUser> = {}): FakeUser {
  return { id, login, name: null, avatarUrl: `https://avatars.example/${id}`, ...over };
}

/** A merged PR whose `updatedAt` is `number` hours after 2024-01-01, so newer numbers sort first. */
export function fakePullRequest(
  number: number,
  over: Partial<FakePullRequest> = {},
): FakePullRequest {
  const updatedAt = new Date(BASE_TIME + number * HOUR_MS).toISOString();
  return {
    nodeId: `PR_${number}`,
    id: 1000 + number,
    number,
    title: `PR ${number}`,
    state: 'MERGED',
    author: fakeUser(1, 'ada'),
    createdAt: new Date(BASE_TIME + (number - 1) * HOUR_MS).toISOString(),
    updatedAt,
    mergedAt: updatedAt,
    ...over,
  };
}

export function fakeIssue(number: number, over: Partial<FakeIssue> = {}): FakeIssue {
  const at = new Date(BASE_TIME + number * HOUR_MS).toISOString();
  return {
    nodeId: `I_${number}`,
    id: 5000 + number,
    number,
    title: `Issue ${number}`,
    state: 'CLOSED',
    stateReason: 'COMPLETED',
    createdAt: at,
    closedAt: at,
    updatedAt: at,
    author: fakeUser(2, 'grace'),
    ...over,
  };
}
