import { defineConfig } from 'drizzle-kit';

// Migrations are generated from the schema; they are applied by the DB layer (later milestone).
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/main/db/schema.ts',
  out: './drizzle',
});
