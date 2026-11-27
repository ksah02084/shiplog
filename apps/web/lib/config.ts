import 'server-only';
import { loadWebConfig, type WebConfig } from '@shiplog/config';

let config: WebConfig | undefined;

/**
 * The validated web configuration, loaded once per process on first use. Loading is lazy so that
 * `next build` does not need a database URL. An invalid environment throws `CONFIG_INVALID`
 * naming every problem.
 */
export function getWebConfig(): WebConfig {
  config ??= loadWebConfig(process.env);
  return config;
}
