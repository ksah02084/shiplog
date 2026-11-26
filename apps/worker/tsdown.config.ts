import { defineConfig } from 'tsdown';

// Workspace packages export TypeScript source (CONVENTIONS §2.1), so they are bundled in;
// third-party dependencies stay external and are installed next to the bundle.
export default defineConfig({
  entry: ['src/main.ts', 'src/cli.ts'],
  format: 'esm',
  platform: 'node',
  outDir: 'dist',
  deps: { alwaysBundle: [/^@shiplog\//] },
});
