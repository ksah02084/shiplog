export type {
  ClassifiableFile,
  ClassificationContext,
  CommitAuthorFacts,
  CommitFacts,
  CommitFactsContext,
  FileChangeFacts,
  Reclassified,
  StoredCommit,
} from './commit-facts';
export {
  buildCommitFacts,
  classifyFileChange,
  reclassifyCommit,
  SUBJECT_MAX_CHARS,
} from './commit-facts';
