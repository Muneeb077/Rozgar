import { defineConfig } from 'drizzle-kit';

// Migrations are generated from the frozen schema into src/main/db/migrations and applied on startup
// by src/main/db/client.ts (copied next to the main bundle at build time).
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/main/db/schema.ts',
  out: './src/main/db/migrations',
});
