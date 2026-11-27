import { resolve } from 'node:path';
import { loadEnvConfig } from '@next/env';
import type { NextConfig } from 'next';
import { staticSecurityHeaders } from './lib/security-headers';

// Next.js only reads `.env` files next to this package; the repository keeps one `.env` at its root
// (shared with the worker), so load that one instead. `forceReload` is needed because Next has
// already loaded (and cached) apps/web by the time this file runs. Variables already present in
// the environment win over the file. Every script runs with apps/web as its working directory.
loadEnvConfig(
  resolve(process.cwd(), '../..'),
  process.env.NODE_ENV !== 'production',
  undefined,
  true,
);

const nextConfig: NextConfig = {
  transpilePackages: ['@shiplog/core', '@shiplog/config', '@shiplog/db'],
  // The Postgres driver stays a plain Node dependency instead of being bundled.
  serverExternalPackages: ['postgres'],
  poweredByHeader: false,
  // Do not let the dev server write generated tool files into the repository.
  agentRules: false,
  turbopack: {
    // docs/METRICS.md is bundled as a string for the methodology page.
    rules: { '*.md': { loaders: ['./markdown-loader.cjs'], as: '*.js' } },
  },
  async headers() {
    return [{ source: '/:path*', headers: staticSecurityHeaders() }];
  },
};

export default nextConfig;
