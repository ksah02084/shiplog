export { aliasesFromCommits } from './aliases';
export { isBot } from './bots';
export type { DisplayNameInput } from './display-name';
export { displayNameFor } from './display-name';
export type { Noreply } from './email';
export { parseNoreply } from './email';
export type { IdentityGroup } from './groups';
export { buildGroups } from './groups';
export type { Mailmap } from './mailmap';
export { parseMailmap } from './mailmap';
export { resolveGroups, resolveIdentities } from './resolve';
export { sanitizeGitName } from './sanitize';
export type {
  AliasDraft,
  AliasSource,
  IdentityPorts,
  IdentityResolution,
  LookupLoginsFn,
  NameCount,
  PersonDraft,
  PersonKind,
  RawAlias,
  ResolutionDraft,
  ResolveEmailsFn,
} from './types';
