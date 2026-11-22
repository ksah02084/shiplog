// Stand-in for the `server-only` package in tests: the real one throws outside the Next.js server
// bundle, and web's server modules are tested directly (see vitest.config.ts).
export {};
