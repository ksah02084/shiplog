import 'server-only';
import { type ErrorCode, isAppError, parseRepoUrl, toAppError, userMessage } from '@shiplog/core';
import type { RequestAnalysisResult } from '@shiplog/db/commands';
import { analyzingPath, repoPath } from './urls';
import { AnalyzeInputSchema } from './view-params';

/** Failure shape returned to the form; success redirects, so it never carries data. */
export interface AnalyzeFailure {
  ok: false;
  code: ErrorCode;
  /** Safe, user-facing copy from `userMessage`; never contains the submitted text. */
  message: string;
}

export type AnalyzeOutcome = { ok: true; redirectTo: string } | AnalyzeFailure;

export interface AnalyzeDeps {
  request: (owner: string, name: string) => Promise<RequestAnalysisResult>;
  logError: (fields: { err: Error; code: ErrorCode }, message: string) => void;
}

function failure(code: ErrorCode): AnalyzeFailure {
  return { ok: false, code, message: userMessage(code) };
}

/**
 * Handles a submitted repository (UI 4.1): validates the input, asks for an analysis and says where
 * to go next. A repository analyzed within the cooldown goes straight to its dashboard; a new or
 * already active run goes to its progress page. Expected failures (bad input, capacity) become a
 * result for the form; anything unexpected is logged and reported as a generic error.
 */
export async function analyzeRepoInput(deps: AnalyzeDeps, input: unknown): Promise<AnalyzeOutcome> {
  const parsedInput = AnalyzeInputSchema.safeParse(input);
  if (!parsedInput.success) return failure('INVALID_REPO_URL');

  try {
    const { owner, name } = parseRepoUrl(parsedInput.data.repo);
    const result = await deps.request(owner, name);
    return {
      ok: true,
      redirectTo:
        result.kind === 'cooldown'
          ? repoPath(owner, name)
          : analyzingPath(owner, name, result.runId),
    };
  } catch (error) {
    if (isAppError(error, 'INVALID_REPO_URL') || isAppError(error, 'CAPACITY_EXCEEDED')) {
      return failure(error.code);
    }
    const appError = toAppError(error);
    deps.logError({ err: appError, code: appError.code }, 'analysis request failed');
    return failure('INTERNAL');
  }
}
