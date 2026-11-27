/**
 * Runs once when the server starts. Validating the configuration here makes a missing or invalid
 * environment variable stop the server at boot, listing every problem (CONVENTIONS 6), instead of
 * surfacing as a 500 on the first request.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { getWebConfig } = await import('./lib/config');
  getWebConfig();
}
