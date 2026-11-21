# 0007 — Biome for linting and formatting

Status: Accepted

## Context
The monorepo needs consistent formatting, lint rules (including React hooks and accessibility), and enforcement of package dependency rules, with fast CI and few dependencies. Options: ESLint (flat config) + Prettier + plugins (typescript-eslint, react-hooks, jsx-a11y, import/boundaries), or Biome.

## Decision
Use Biome 2 as the single linter and formatter (`biome.json` at the root, `biome ci .` in CI). Dependency rules are enforced with `noRestrictedImports` overrides per path plus pnpm's strict dependency isolation. Next.js's own lint integration is not used.

## Consequences
- One fast tool and one config instead of ~8 packages; formatting and linting cannot disagree.
- Some typescript-eslint type-aware rules have no Biome equivalent; we compensate with `strict` TypeScript settings, Biome's floating-promise rule when available in the pinned version, and review.
- If a critical rule becomes necessary that Biome lacks, we may add a narrowly scoped ESLint config for that rule only, via a new ADR.
