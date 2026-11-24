import type {
  blameFiles,
  blameSegments,
  blobStats,
  commitAuthors,
  commits,
  emailResolutions,
  fileChanges,
  httpEtags,
  issues,
  llmCache,
  people,
  personAliases,
  prCommits,
  prFiles,
  prIssueLinks,
  prReviews,
  prSummaries,
  pullRequests,
  repoNames,
  repos,
  runAreaPersonStats,
  runAreaPersonWeekly,
  runAreas,
  runEvents,
  runFeatureClusters,
  runFiles,
  runPersonNarratives,
  runPersonStats,
  runPersonWeekly,
  runPrCredits,
  runPrs,
  runRepoStats,
  runs,
} from '../schema';

// Row factories return insert-ready rows with valid defaults. Pass overrides for the columns a
// test cares about. Rows are deterministic: ids come from a counter and dates are fixed.

type Build<Row, Required extends keyof Row = never> = Partial<Row> & Pick<Row, Required>;

const AT = new Date('2026-01-01T00:00:00.000Z');
const WEEK = '2026-01-05';

let counter = 0;

/** Next unique positive integer for ids, numbers and names. */
export function nextId(): number {
  counter += 1;
  return counter;
}

/** A valid 40-character lowercase hex sha derived from a number. */
export function fakeSha(seed: number = nextId()): string {
  return seed.toString(16).padStart(40, '0');
}

export function buildRepo(o: Partial<typeof repos.$inferInsert> = {}): typeof repos.$inferInsert {
  const id = nextId();
  return {
    id,
    nodeId: `R_${id}`,
    owner: 'Acme',
    name: `Repo${id}`,
    defaultBranch: 'main',
    isPrivate: false,
    isFork: false,
    isArchived: false,
    sizeKb: 100,
    ghCreatedAt: AT,
    ...o,
  };
}

export function buildRepoName(
  o: Build<typeof repoNames.$inferInsert, 'repoId'>,
): typeof repoNames.$inferInsert {
  const id = nextId();
  return { ownerLower: 'acme', nameLower: `repo${id}`, lastSeenAt: AT, ...o };
}

export function buildRun(o: Partial<typeof runs.$inferInsert> = {}): typeof runs.$inferInsert {
  const id = nextId();
  return {
    requestedOwner: 'Acme',
    requestedName: `Repo${id}`,
    requestedKey: `acme/repo${id}`,
    kind: 'full',
    ...o,
  };
}

export function buildRunEvent(
  o: Build<typeof runEvents.$inferInsert, 'runId'>,
): typeof runEvents.$inferInsert {
  return { level: 'info', code: 'test', message: 'test event', ...o };
}

export function buildPerson(
  o: Partial<typeof people.$inferInsert> = {},
): typeof people.$inferInsert {
  const id = nextId();
  return {
    kind: 'user',
    githubUserId: id,
    login: `user${id}`,
    displayName: `User ${id}`,
    ...o,
  };
}

export function buildEmailResolution(
  o: Partial<typeof emailResolutions.$inferInsert> = {},
): typeof emailResolutions.$inferInsert {
  return {
    emailHmac: `email-hmac-${nextId()}`,
    status: 'not_found',
    source: 'api',
    checkedAt: AT,
    ...o,
  };
}

export function buildPersonAlias(
  o: Build<typeof personAliases.$inferInsert, 'repoId' | 'personId'>,
): typeof personAliases.$inferInsert {
  return {
    emailHmac: `email-hmac-${nextId()}`,
    groupKey: 'group-key',
    source: 'api',
    displayName: 'Ada',
    commitCount: 1,
    sampleCommitSha: fakeSha(),
    firstSeenAt: AT,
    lastSeenAt: AT,
    ...o,
  };
}

export function buildCommit(
  o: Build<typeof commits.$inferInsert, 'repoId'>,
): typeof commits.$inferInsert {
  return {
    sha: fakeSha(),
    authorEmailHmac: 'author-hmac',
    authorName: 'Ada',
    committerEmailHmac: 'committer-hmac',
    authoredAt: AT,
    committedAt: AT,
    subject: 'feat: add thing',
    isFirstParent: true,
    filesChanged: 1,
    additionsRaw: 10,
    deletionsRaw: 2,
    isSweep: false,
    ingestedRunId: '00000000-0000-7000-8000-000000000000',
    ...o,
  };
}

export function buildCommitAuthor(
  o: Build<typeof commitAuthors.$inferInsert, 'repoId' | 'sha'>,
): typeof commitAuthors.$inferInsert {
  return { emailHmac: 'author-hmac', role: 'author', name: 'Ada', ...o };
}

export function buildFileChange(
  o: Build<typeof fileChanges.$inferInsert, 'repoId' | 'sha'>,
): typeof fileChanges.$inferInsert {
  return {
    path: 'src/index.ts',
    additions: 10,
    deletions: 2,
    fileClass: 'source',
    isOutlier: false,
    classifierVersion: 1,
    ...o,
  };
}

export function buildBlobStats(
  o: Build<typeof blobStats.$inferInsert, 'repoId'>,
): typeof blobStats.$inferInsert {
  return {
    blobSha: fakeSha(),
    lineCount: 10,
    byteSize: 200,
    isBinary: false,
    hasGeneratedMarker: false,
    ...o,
  };
}

export function buildBlameFile(
  o: Build<typeof blameFiles.$inferInsert, 'repoId'>,
): typeof blameFiles.$inferInsert {
  return {
    path: 'src/index.ts',
    blobSha: fakeSha(),
    blameVersion: 'v1',
    status: 'ok',
    totalLines: 10,
    durationMs: 5,
    ...o,
  };
}

export function buildBlameSegment(
  o: Build<typeof blameSegments.$inferInsert, 'repoId' | 'path' | 'blobSha' | 'blameVersion'>,
): typeof blameSegments.$inferInsert {
  return { commitSha: fakeSha(), lineCount: 10, ...o };
}

export function buildPullRequest(
  o: Build<typeof pullRequests.$inferInsert, 'repoId'>,
): typeof pullRequests.$inferInsert {
  const number = nextId();
  return {
    number,
    ghId: number,
    nodeId: `PR_${number}`,
    title: 'Add thing',
    state: 'merged',
    createdAt: AT,
    updatedAtGh: AT,
    mergedAt: AT,
    baseRef: 'main',
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    ...o,
  };
}

export function buildPrReview(
  o: Build<typeof prReviews.$inferInsert, 'repoId' | 'prNumber'>,
): typeof prReviews.$inferInsert {
  return {
    ghId: nextId(),
    state: 'approved',
    submittedAt: AT,
    inlineCommentCount: 0,
    bodyLength: 0,
    isSubstantive: false,
    ...o,
  };
}

export function buildPrFile(
  o: Build<typeof prFiles.$inferInsert, 'repoId' | 'prNumber'>,
): typeof prFiles.$inferInsert {
  return { path: 'src/index.ts', additions: 10, deletions: 2, ...o };
}

export function buildPrCommit(
  o: Build<typeof prCommits.$inferInsert, 'repoId' | 'prNumber'>,
): typeof prCommits.$inferInsert {
  return { sha: fakeSha(), ...o };
}

export function buildPrIssueLink(
  o: Build<typeof prIssueLinks.$inferInsert, 'repoId' | 'prNumber'>,
): typeof prIssueLinks.$inferInsert {
  return { issueNumber: nextId(), ...o };
}

export function buildIssue(
  o: Build<typeof issues.$inferInsert, 'repoId'>,
): typeof issues.$inferInsert {
  const number = nextId();
  return {
    number,
    ghId: number,
    title: 'A bug',
    state: 'open',
    createdAt: AT,
    updatedAtGh: AT,
    commentCount: 0,
    reactionCount: 0,
    participantCount: 1,
    ...o,
  };
}

export function buildHttpEtag(
  o: Partial<typeof httpEtags.$inferInsert> = {},
): typeof httpEtags.$inferInsert {
  return { key: `GET https://api.example.test/${nextId()}`, etag: 'W/"abc"', body: {}, ...o };
}

export function buildPrSummary(
  o: Build<typeof prSummaries.$inferInsert, 'repoId' | 'prNumber'>,
): typeof prSummaries.$inferInsert {
  return {
    promptVersion: 'pr-summary@1',
    provider: 'test',
    model: 'test-model',
    inputHash: 'hash',
    status: 'ok',
    ...o,
  };
}

export function buildLlmCache(
  o: Build<typeof llmCache.$inferInsert, 'repoId'>,
): typeof llmCache.$inferInsert {
  return {
    cacheKey: `cache-key-${nextId()}`,
    purpose: 'person_narrative',
    subject: 'person:1',
    promptVersion: 'person-narrative@1',
    provider: 'test',
    model: 'test-model',
    inputHash: 'hash',
    status: 'ok',
    ...o,
  };
}

const ZERO_COUNTS = {};

export function buildRunRepoStats(
  o: Build<typeof runRepoStats.$inferInsert, 'runId'>,
): typeof runRepoStats.$inferInsert {
  return {
    contributors: 1,
    botsExcluded: 0,
    unlinkedPeople: 0,
    commits: 1,
    linesAddedEffective: 10,
    linesDeletedEffective: 2,
    linesExcluded: ZERO_COUNTS,
    linesByClass: ZERO_COUNTS,
    ownershipLinesTotal: 10,
    survivingLinesAttributed: 8,
    prsMerged: 1,
    prsByKind: ZERO_COUNTS,
    reviewsSubstantive: 0,
    issuesClosed: 0,
    modulesCount: 1,
    modulesAtRisk: 0,
    headFilesByClass: ZERO_COUNTS,
    ...o,
  };
}

export function buildRunFile(
  o: Build<typeof runFiles.$inferInsert, 'runId'>,
): typeof runFiles.$inferInsert {
  return {
    path: 'src/index.ts',
    blobSha: fakeSha(),
    fileClass: 'source',
    lineCount: 10,
    byteSize: 200,
    areaId: 0,
    moduleAreaId: 0,
    ...o,
  };
}

export function buildRunArea(
  o: Build<typeof runAreas.$inferInsert, 'runId'>,
): typeof runAreas.$inferInsert {
  return {
    id: 0,
    path: '',
    depth: 0,
    name: 'repo',
    isModule: true,
    moduleKind: 'root',
    fileCount: 1,
    filesByClass: ZERO_COUNTS,
    ownershipLines: 10,
    survivingAttributedLines: 8,
    contributors: 1,
    commits: 1,
    linesAddedEffective: 10,
    linesDeletedEffective: 2,
    ownershipCoverage: 1,
    ...o,
  };
}

export function buildRunAreaPersonStats(
  o: Build<typeof runAreaPersonStats.$inferInsert, 'runId' | 'personId'>,
): typeof runAreaPersonStats.$inferInsert {
  return {
    areaId: 0,
    survivingLines: 8,
    survivingShare: 1,
    linesAddedEffective: 10,
    linesDeletedEffective: 2,
    commits: 1,
    prsMerged: 1,
    firstAt: AT,
    lastAt: AT,
    ...o,
  };
}

export function buildRunAreaPersonWeekly(
  o: Build<typeof runAreaPersonWeekly.$inferInsert, 'runId' | 'personId'>,
): typeof runAreaPersonWeekly.$inferInsert {
  return { areaId: 0, week: WEEK, commits: 1, ...o };
}

export function buildRunPersonStats(
  o: Build<typeof runPersonStats.$inferInsert, 'runId' | 'personId'>,
): typeof runPersonStats.$inferInsert {
  return {
    isBot: false,
    commits: 1,
    linesAddedEffective: 10,
    linesDeletedEffective: 2,
    linesAddedRaw: 10,
    linesDeletedRaw: 2,
    linesExcluded: ZERO_COUNTS,
    linesByClass: ZERO_COUNTS,
    linesAddedOwnership: 10,
    survivingLines: 8,
    survivingShare: 1,
    churnLinesSelf: 0,
    churnLinesOthers: 0,
    commitsReverted: 0,
    filesTouched: 1,
    modulesTouched: 1,
    modulesTopOwner: 1,
    modulesSoleKnowledge: 0,
    prsOpened: 1,
    prsMerged: 1,
    prsByKind: ZERO_COUNTS,
    issuesClosed: 0,
    issuesClosedWeighted: 0,
    reviewsSubstantive: 0,
    reviewsApprovalOnly: 0,
    reviewsTotal: 0,
    prsReviewed: 0,
    authorsReviewed: 0,
    firstResponses: 0,
    firstContributionAt: AT,
    lastContributionAt: AT,
    tenureDays: 0,
    activeWeeks: 1,
    activeWeekRatio: 1,
    ...o,
  };
}

export function buildRunPersonWeekly(
  o: Build<typeof runPersonWeekly.$inferInsert, 'runId' | 'personId'>,
): typeof runPersonWeekly.$inferInsert {
  return { week: WEEK, commits: 1, ...o };
}

export function buildRunPr(
  o: Build<typeof runPrs.$inferInsert, 'runId'>,
): typeof runPrs.$inferInsert {
  return {
    prNumber: nextId(),
    kind: 'feat',
    kindSource: 'conventional_title',
    linesEffective: 10,
    isReverted: false,
    ...o,
  };
}

export function buildRunPrCredit(
  o: Build<typeof runPrCredits.$inferInsert, 'runId' | 'personId'>,
): typeof runPrCredits.$inferInsert {
  return { prNumber: 1, role: 'author', ...o };
}

export function buildRunFeatureCluster(
  o: Build<typeof runFeatureClusters.$inferInsert, 'runId'>,
): typeof runFeatureClusters.$inferInsert {
  return {
    id: nextId(),
    areaId: 0,
    key: 'cluster-key',
    name: 'Cluster',
    nameSource: 'fallback',
    kindCounts: ZERO_COUNTS,
    firstMergedAt: AT,
    lastMergedAt: AT,
    ...o,
  };
}

export function buildRunPersonNarrative(
  o: Build<typeof runPersonNarratives.$inferInsert, 'runId' | 'personId'>,
): typeof runPersonNarratives.$inferInsert {
  return {
    llmCacheKey: 'cache-key',
    promptVersion: 'person-narrative@1',
    provider: 'test',
    model: 'test-model',
    narrative: { headline: 'h', themes: [], notable: [] },
    claimsTotal: 0,
    claimsDropped: 0,
    ...o,
  };
}
