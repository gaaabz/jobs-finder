import 'server-only';
import { loadWorkspaceEnv, prisma } from '@jobs-finder/database';

/**
 * Next.js only reads .env files sitting next to the app it starts, and DATABASE_URL lives
 * at the workspace root where the harness reads it from too — one file, one password.
 * loadWorkspaceEnv walks up until it finds it.
 *
 * It runs here rather than in instrumentation.ts because the client in
 * @jobs-finder/database is lazy: it reads DATABASE_URL on first query, not on import. Any
 * module that can reach the database has to go through this one, so the variable is loaded
 * by construction whatever order Next.js chooses to evaluate modules in.
 */
loadWorkspaceEnv();

export { prisma };
