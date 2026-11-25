import type { IssueNode } from '../queries/issues';
import type { IssueRecord } from '../types';
import { mapActor } from './actor';

// `DUPLICATE` is a close that did not deliver work, like `NOT_PLANNED` (METRICS §4.4).
const STATE_REASONS: Record<string, IssueRecord['stateReason']> = {
  COMPLETED: 'completed',
  NOT_PLANNED: 'not_planned',
  DUPLICATE: 'not_planned',
  REOPENED: 'reopened',
};

export function mapIssue(node: IssueNode): IssueRecord {
  return {
    nodeId: node.id,
    ghId: node.databaseId,
    number: node.number,
    title: node.title,
    state: node.state === 'OPEN' ? 'open' : 'closed',
    stateReason: (node.stateReason && STATE_REASONS[node.stateReason]) || null,
    author: mapActor(node.author),
    createdAt: node.createdAt,
    closedAt: node.closedAt,
    updatedAt: node.updatedAt,
    commentCount: node.comments.totalCount,
    reactionCount: node.reactions.totalCount,
    participantCount: node.participants.totalCount,
    labels: node.labels.map((label) => label.name.toLowerCase()),
  };
}
