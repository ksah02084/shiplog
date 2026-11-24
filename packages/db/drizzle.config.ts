import { defineConfig } from 'drizzle-kit';

// The drizzle-kit CLI runs outside the apps, so it reads the environment itself.
// biome-ignore lint/style/noProcessEnv: tooling config, not application code
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required — copy .env.example to .env');

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
  casing: 'snake_case',
  dbCredentials: { url },
});
