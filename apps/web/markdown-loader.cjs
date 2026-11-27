// Turbopack loader (see next.config.ts): turns a `.md` import into a string module, so
// docs/METRICS.md is compiled into the bundle at build time and nothing reads the file at runtime.
module.exports = function markdownLoader(source) {
  return `export const text = ${JSON.stringify(source)};`;
};
