import { AppError } from '@shiplog/core';
import type { GitRunner } from '../run-git';

export interface StubCall {
  args: string[];
  cwd?: string;
}

/** A `GitRunner` that returns canned output (or throws) without spawning anything. */
export function createStubRunner(
  respond: (args: string[]) => Buffer[] | string | AppError,
): GitRunner & { calls: StubCall[] } {
  const calls: StubCall[] = [];
  function output(args: string[], cwd?: string): Buffer[] {
    calls.push({ args, cwd });
    const result = respond(args);
    if (result instanceof AppError) throw result;
    return typeof result === 'string' ? [Buffer.from(result)] : result;
  }
  return {
    calls,
    async *run(args, opts) {
      for (const chunk of output(args, opts?.cwd)) yield chunk;
    },
    async runToString(args, opts) {
      return Buffer.concat(output(args, opts?.cwd)).toString('utf8');
    },
  };
}

/** A `GIT_FAILED` error like the runner produces for a non-zero exit. */
export function gitFailed(exitCode: number, stderr = ''): AppError {
  return new AppError('GIT_FAILED', `git failed with exit code ${exitCode}`, {
    details: { exitCode, stderr },
  });
}
