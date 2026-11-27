import {
  isInformationalWarning,
  RUN_WARNING_CODES,
  type RunWarning,
  type RunWarningCode,
  warningCopy,
} from '@shiplog/core';

function isWarningCode(code: string): code is RunWarningCode {
  return (RUN_WARNING_CODES as readonly string[]).includes(code);
}

/**
 * User-facing warnings of a run: the copy comes from core, never from the stored developer
 * message (ARCHITECTURE 9). Codes this build does not know, and informational ones (summaries
 * switched off by configuration), are left out.
 */
export function displayWarnings(
  warnings: readonly Pick<RunWarning, 'code'>[],
): { code: RunWarningCode; message: string }[] {
  return warnings
    .filter((warning) => isWarningCode(warning.code) && !isInformationalWarning(warning.code))
    .map((warning) => ({ code: warning.code, message: warningCopy(warning.code) }));
}
