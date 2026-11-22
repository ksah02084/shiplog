import { z } from 'zod';
import { type Env, intVar, parseConfig, requiredString, sharedEnvShape, urlVar } from './shared';

const WebEnvSchema = z
  .object({
    ...sharedEnvShape,
    APP_BASE_URL: requiredString().pipe(urlVar(/^https?$/, 'http(s)')),
    REFRESH_COOLDOWN_MINUTES: intVar(60, 0),
    MAX_ACTIVE_RUNS: intVar(20, 1),
    // Reverse proxies in front of the app that append to `X-Forwarded-For`; the rate limiter skips them.
    TRUSTED_PROXY_HOPS: intVar(0, 0, 10),
  })
  .transform((env) => ({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    databaseUrl: env.DATABASE_URL,
    appBaseUrl: env.APP_BASE_URL,
    refreshCooldownMinutes: env.REFRESH_COOLDOWN_MINUTES,
    maxActiveRuns: env.MAX_ACTIVE_RUNS,
    trustedProxyHops: env.TRUSTED_PROXY_HOPS,
  }));

export type WebConfig = ReturnType<typeof loadWebConfig>;

/** Validates the web app environment. Throws `CONFIG_INVALID` listing every problem. */
export function loadWebConfig(env: Env) {
  return parseConfig(WebEnvSchema, env);
}
