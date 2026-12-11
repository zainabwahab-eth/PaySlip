import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Migrations need a direct (non-pooled) connection: Neon's pooler runs in
 * transaction mode, which breaks the advisory locks Prisma Migrate uses.
 * DIRECT_URL wins; otherwise the pooled host is turned into the direct one.
 */
function migrationUrl(): string | undefined {
  if (process.env.DIRECT_URL) return process.env.DIRECT_URL;
  return process.env.DATABASE_URL?.replace('-pooler.', '.');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: migrationUrl(),
  },
});
