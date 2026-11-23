export interface ConventionalSubject {
  /** Lowercased type, e.g. `feat`. */
  type: string;
  scope: string | null;
  isBreaking: boolean;
}

const CONVENTIONAL_RE = /^(\w+)(?:\(([^)]*)\))?(!)?:/;

/** Parses a Conventional Commit subject (METRICS §4.2 rule 1); null when it does not match. */
export function parseConventional(subject: string): ConventionalSubject | null {
  const match = CONVENTIONAL_RE.exec(subject);
  if (!match?.[1]) return null;
  return {
    type: match[1].toLowerCase(),
    scope: match[2] || null,
    isBreaking: match[3] === '!',
  };
}
