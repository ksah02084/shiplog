export type {
  AreaRow,
  AreaTree,
  DirInfo,
  HeadFile,
  ModuleAssignment,
  PrAreas,
  PrFile,
  RenameEvent,
} from './areas';
export {
  baseName,
  buildAreaRows,
  buildAreaTree,
  buildLineage,
  detectModules,
  dirOf,
  emptyClassCounts,
  isManifestFile,
  isTestFixtureDir,
  moduleAreaIds,
  summarizePrFiles,
  weeklyAreaIds,
} from './areas';
export { computeChurn } from './churn';
export type { ClassifyContext, GitAttributes } from './classify';
export {
  BINARY_PROBE_BYTES,
  CLASSIFIER_VERSION,
  COUNTED_CLASSES,
  classifyPath,
  GENERATED_MARKER_BYTES,
  hasGeneratedMarker,
  hasNulByte,
  OWNERSHIP_CLASSES,
  parseGitattributes,
} from './classify';
export type { CreditedClusterPr, FeatureClusterRow } from './clusters';
export {
  buildAllFeatureClusters,
  buildFeatureClusters,
  kindCountsOf,
  scopeOf,
} from './clusters';
export type { AppErrorOptions, ErrorCode } from './errors';
export {
  AppError,
  ERROR_DEFAULTS,
  isAppError,
  isInformationalWarning,
  RUN_WARNING_CODES,
  toAppError,
  userMessage,
  warningCopy,
} from './errors';
export type { CoAuthor, ConventionalSubject } from './history';
export { parseCoAuthorTrailer, parseConventional, parsePrSuffix, parseReverts } from './history';
export type {
  AliasDraft,
  AliasSource,
  DisplayNameInput,
  IdentityGroup,
  IdentityPorts,
  IdentityResolution,
  LookupLoginsFn,
  Mailmap,
  NameCount,
  Noreply,
  PersonDraft,
  PersonKind,
  RawAlias,
  ResolutionDraft,
  ResolveEmailsFn,
} from './identity';
export {
  aliasesFromCommits,
  buildGroups,
  displayNameFor,
  isBot,
  parseMailmap,
  parseNoreply,
  resolveGroups,
  resolveIdentities,
  sanitizeGitName,
} from './identity';
export {
  CLUSTER_NAME_PROMPT_VERSION,
  PERSON_NARRATIVE_PROMPT_VERSION,
  PR_SUMMARY_PROMPT_VERSION,
} from './llm';
export type {
  AggregateCommit,
  AreaWeeklyRow,
  CommitAggregates,
  CommitAggregator,
  IssueCredit,
  IssueInput,
  IssueTotals,
  MetricDefinition,
  MetricId,
  MetricUnit,
  PersonId,
  PersonStatsRow,
  PersonWeekly,
  PersonWeeklyRow,
  PrCreditEvidence,
  PrFact,
  RangeBehavior,
  RepoStatsRow,
  RepoWeekly,
  RepoWeeklyRow,
  RevertEdge,
  ReviewInput,
  ReviewPair,
  ReviewState,
} from './metrics';
export {
  addRepoWeeklyEvents,
  buildPersonStatsRows,
  buildPrFacts,
  buildRepoStatsRow,
  classifyPrKind,
  computeCredits,
  computeIssueCredits,
  computePrActivity,
  computeRevertedShas,
  computeReviewMetrics,
  contributorsByWeek,
  countMergedPrsByKind,
  createActivityTracker,
  createCommitAggregator,
  createPersonWeekly,
  createRepoWeekly,
  isSubstantiveReview,
  issueWeight,
  kindOfLabel,
  landingCredits,
  METRIC_IDS,
  METRIC_REGISTRY,
  METRICS_VERSION,
  PR_KINDS,
  REPO_WEEKLY_FIELDS,
  reviewBodyLength,
  reviewBodyText,
  WEEKLY_FIELDS,
} from './metrics';
export type {
  BlamedCommit,
  OwnershipArea,
  OwnershipPerson,
  OwnershipResult,
} from './ownership';
export {
  blameVersion,
  busFactor,
  createOwnershipAccumulator,
  extrapolate,
  ownershipCoverage,
  planBlame,
  riskFor,
  SINGLE_OWNER_MIN_LINES,
  survivalRate,
} from './ownership';
export type { ParsedRepoUrl } from './repo-url';
export { parseRepoUrl } from './repo-url';
export type {
  ClassifiableFile,
  ClassificationContext,
  CommitAuthorFacts,
  CommitFacts,
  CommitFactsContext,
  FileChangeFacts,
  Reclassified,
  StoredCommit,
} from './scan';
export { buildCommitFacts, classifyFileChange, reclassifyCommit, SUBJECT_MAX_CHARS } from './scan';
export type {
  OutlierCandidate,
  SweepCommit,
  SweepContext,
  SweepReason,
  SweepResult,
} from './sweep';
export {
  detectSweep,
  isOutlier,
  OUTLIER_LINE_THRESHOLD,
  parseIgnoreRevs,
  SWEEP_VERSION,
} from './sweep';
export type { DateRange } from './time';
export {
  isoWeekStart,
  isoWeekStartMs,
  isRangeParam,
  parseRange,
  weekKey,
  weeksBetween,
} from './time';
export type {
  Clock,
  FileClass,
  GithubActor,
  IdentityCommit,
  Logger,
  PrKind,
  RawCommit,
  RawFileChange,
  RunWarning,
  RunWarningCode,
} from './types';
export type { MapConcurrentOptions } from './util';
export {
  batched,
  getOrCreate,
  hmacEmail,
  mapConcurrent,
  normalizeEmail,
  sha256Hex,
} from './util';
