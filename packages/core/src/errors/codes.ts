export type ErrorCode =
  | 'INVALID_REPO_URL'
  | 'REPO_NOT_FOUND'
  | 'REPO_PRIVATE_NOT_ALLOWED'
  | 'REPO_TOO_LARGE'
  | 'REPO_EMPTY'
  | 'CAPACITY_EXCEEDED'
  | 'RATE_LIMITED'
  | 'INVALID_INPUT'
  | 'CONFIG_INVALID'
  | 'GIT_FAILED'
  | 'GIT_TIMEOUT'
  | 'GIT_PARSE_ERROR'
  | 'CLONE_TIMEOUT'
  | 'GITHUB_RATE_LIMITED'
  | 'GITHUB_UNAVAILABLE'
  | 'GITHUB_AUTH'
  | 'GITHUB_NOT_FOUND'
  | 'GITHUB_BAD_RESPONSE'
  | 'LLM_RATE_LIMITED'
  | 'LLM_UNAVAILABLE'
  | 'LLM_INVALID_OUTPUT'
  | 'LLM_REFUSED'
  | 'LLM_BAD_REQUEST'
  | 'LLM_MODEL_UNAVAILABLE'
  | 'LLM_AUTH'
  | 'ABORTED'
  | 'INTERNAL';

/** Whether retrying the same operation can succeed, per code. Overridable per error. */
export const ERROR_DEFAULTS: Record<ErrorCode, { retryable: boolean }> = {
  INVALID_REPO_URL: { retryable: false },
  REPO_NOT_FOUND: { retryable: false },
  REPO_PRIVATE_NOT_ALLOWED: { retryable: false },
  REPO_TOO_LARGE: { retryable: false },
  REPO_EMPTY: { retryable: false },
  CAPACITY_EXCEEDED: { retryable: false },
  RATE_LIMITED: { retryable: true },
  INVALID_INPUT: { retryable: false },
  CONFIG_INVALID: { retryable: false },
  GIT_FAILED: { retryable: false },
  GIT_TIMEOUT: { retryable: true },
  GIT_PARSE_ERROR: { retryable: false },
  CLONE_TIMEOUT: { retryable: true },
  GITHUB_RATE_LIMITED: { retryable: true },
  GITHUB_UNAVAILABLE: { retryable: true },
  GITHUB_AUTH: { retryable: false },
  GITHUB_NOT_FOUND: { retryable: false },
  GITHUB_BAD_RESPONSE: { retryable: false },
  LLM_RATE_LIMITED: { retryable: true },
  LLM_UNAVAILABLE: { retryable: true },
  LLM_INVALID_OUTPUT: { retryable: false },
  LLM_REFUSED: { retryable: false },
  LLM_BAD_REQUEST: { retryable: false },
  LLM_MODEL_UNAVAILABLE: { retryable: false },
  LLM_AUTH: { retryable: false },
  ABORTED: { retryable: false },
  INTERNAL: { retryable: false },
};

/** Safe, user-facing copy per code. Never include internal detail here. */
export const USER_MESSAGES: Record<ErrorCode, string> = {
  INVALID_REPO_URL:
    'That does not look like a GitHub repository. Use owner/repo or a github.com URL.',
  REPO_NOT_FOUND: 'We could not find that repository on GitHub.',
  REPO_PRIVATE_NOT_ALLOWED: 'This repository is private. Only public repositories can be analyzed.',
  REPO_TOO_LARGE: 'This repository is larger than the size limit for analysis.',
  REPO_EMPTY: 'This repository has no commits to analyze.',
  CAPACITY_EXCEEDED: 'Too many analyses are running right now. Please try again later.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  INVALID_INPUT: 'That input is not valid.',
  CONFIG_INVALID: 'The service is misconfigured. Please contact the operator.',
  GIT_FAILED: 'Reading the repository history failed.',
  GIT_TIMEOUT: 'Reading the repository history took too long.',
  GIT_PARSE_ERROR: 'The repository history could not be understood.',
  CLONE_TIMEOUT: 'Downloading the repository took too long.',
  GITHUB_RATE_LIMITED: 'GitHub is rate limiting us. The analysis will continue automatically.',
  GITHUB_UNAVAILABLE: 'GitHub is temporarily unavailable. Please try again later.',
  GITHUB_AUTH: 'The GitHub credentials were rejected. Please contact the operator.',
  GITHUB_NOT_FOUND: 'GitHub could not find the requested data.',
  GITHUB_BAD_RESPONSE: 'GitHub returned a response we could not understand.',
  LLM_RATE_LIMITED: 'The summary provider is rate limiting us. Summaries will be retried.',
  LLM_UNAVAILABLE: 'The summary provider is temporarily unavailable.',
  LLM_INVALID_OUTPUT: 'A generated summary was invalid and was skipped.',
  LLM_REFUSED: 'The summary provider declined to summarize some content.',
  LLM_BAD_REQUEST: 'The summary provider rejected a request, so a summary was skipped.',
  LLM_MODEL_UNAVAILABLE: 'The configured summary model is not available.',
  LLM_AUTH: 'The summary provider credentials were rejected. Summaries are disabled.',
  ABORTED: 'The analysis was cancelled.',
  INTERNAL: 'Something went wrong on our side. Please try again later.',
};
