# 0001 — TypeScript monorepo with pnpm workspaces and Turborepo

Status: Accepted

## Context
ShipLog has a web app (Next.js), a background worker, and several shared libraries (domain logic, database access, git, GitHub, LLM). They share types end to end (metric ids, DTOs, error codes). A small team implements it task by task and needs fast, uniform tooling.

## Decision
- One repository, TypeScript everywhere, strict mode, ESM only, Node ≥ 22.
- pnpm 10 workspaces (`apps/*`, `packages/*`) with strict dependency isolation; Turborepo 2 for task orchestration and caching.
- Internal packages export TypeScript source (no per-package build). Consumers compile them: Next.js via `transpilePackages`, the worker via `tsx` (dev) and `tsdown` (prod bundle), tests via Vitest.
- `moduleResolution: "Bundler"`, extensionless relative imports, `erasableSyntaxOnly` (no TS enums/namespaces).

## Consequences
- Shared types and schemas without publishing or version skew.
- pnpm isolation makes undeclared cross-package imports fail, reinforcing the dependency rules in ARCHITECTURE §3.1.
- No package can be executed directly by plain `node` without a bundler/loader; acceptable since every runtime path goes through Next, tsx, tsdown or Vitest.
- One lockfile and one CI pipeline; upgrades are repository-wide `chore/` PRs.
