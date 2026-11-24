// Lookups only the worker needs (stage inputs and caches). Kept off `@shiplog/db/read`, which is
// the web-facing surface (ARCHITECTURE §3).

export type {
  CommitFileRow,
  CommitRow,
  PrFilesRow,
  PullRequestRow,
} from './aggregation';
export {
  getClosingIssueLinks,
  getCommitOrders,
  getIssues,
  getPersonKinds,
  getPrCreditEvidence,
  getPullRequests,
  getRenameEvents,
  getRevertEdges,
  getReviewPairs,
  streamCommits,
  streamPrFiles,
} from './aggregation';
export type { BlobStatsRecord } from './blob-stats';
export { getBlobStats } from './blob-stats';
export type { EtagRecord } from './etags';
export { getEtag } from './etags';
export type { StoredCommitFacts } from './history';
export {
  countStoredCommits,
  getStoredCommits,
  getUnstoredBlamedShas,
  listAllCommitShas,
  listReclassifyCandidates,
} from './history';
export type {
  AreaCommitLines,
  BlamedCommitRow,
  OwnershipAreaRow,
  OwnershipFileRow,
  OwnershipPersonRow,
} from './ownership';
export {
  getAreaPersonLastAt,
  getBlamedCommits,
  getBlamedShas,
  getCachedBlamePaths,
  getOwnershipAreas,
  getOwnershipFiles,
  getOwnershipPeople,
  getSweepShas,
  streamBlameAreaLines,
} from './ownership';
export type { PrToDetail } from './pull-requests';
export { getPrsNeedingDetails } from './pull-requests';
export type { DueRepo } from './refresh';
export { countActiveRuns, listReposDueForRefresh } from './refresh';
export { findRepoByName } from './repos';
export type { RepoRecord, RunRecord } from './runs';
export { getRepoRecord, getRunRecord } from './runs';
export type {
  CachedPrSummary,
  CurrentSummary,
  LlmCacheEntry,
  NarrativePerson,
  PersonNarrativeInputRow,
  PrSummaryInputRow,
  RunClusterRow,
} from './summaries';
export {
  getCurrentSummaries,
  getLlmCacheEntry,
  getMergedPrsNewestFirst,
  getNarrativePeople,
  getPersonNarrativeInput,
  getPrSummaryCache,
  getPrSummaryInputs,
  getRunClusters,
} from './summaries';
