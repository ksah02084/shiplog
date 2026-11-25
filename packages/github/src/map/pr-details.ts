import type { PrDetailsNode } from '../queries/pr-details';
import type { PrDetails } from '../types';

export function mapPrDetails(node: PrDetailsNode): PrDetails {
  return {
    nodeId: node.id,
    number: node.number,
    files: node.files.nodes.map(({ path, additions, deletions }) => ({
      path,
      additions,
      deletions,
    })),
    commits: node.commits.nodes.map(({ commit }) => {
      const userId = commit.author?.user?.databaseId;
      return {
        sha: commit.oid,
        authorUserIds: userId == null ? [] : [userId],
        messageHeadline: commit.messageHeadline,
      };
    }),
  };
}
