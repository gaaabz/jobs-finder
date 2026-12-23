import path from 'node:path';
import { defineConfig, env } from 'prisma/config';
import { loadWorkspaceEnv } from './src/env';

loadWorkspaceEnv();

/**
 * Prisma 7 moved the connection URL out of schema.prisma: the schema describes shape
 * only, the CLI reads the connection from here, and the runtime client gets it through
 * a driver adapter (see src/index.ts). Two consumers, one source of truth.
 */
export default defineConfig({
  schema: path.join('prisma', 'schema.prisma'),
  datasource: {
    url: env('DATABASE_URL'),
  },
  migrations: {
    path: path.join('prisma', 'migrations'),
  },
});
