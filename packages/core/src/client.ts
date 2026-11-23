// Browser-safe subset of core, exported as `@shiplog/core/client`. Client components import from
// here instead of the package root, whose barrel also reaches modules that use `node:crypto`.
// Everything re-exported below must stay free of `node:*` imports; apps/web has a test that walks
// this file's import graph and fails when one appears.

export type { ErrorCode, RunWarning, RunWarningCode } from './errors';
export {
  isAppError,
  isInformationalWarning,
  RUN_WARNING_CODES,
  userMessage,
  warningCopy,
} from './errors';
export type { MetricDefinition, MetricId, MetricUnit, RangeBehavior } from './metrics/registry';
export { METRIC_REGISTRY } from './metrics/registry';
export type { ParsedRepoUrl } from './repo-url';
export { parseRepoUrl } from './repo-url';
export type { DateRange } from './time';
export { isRangeParam, parseRange } from './time';
