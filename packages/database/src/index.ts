import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/client';

export { loadWorkspaceEnv } from './env';
/** Row types, already exposed under domain names by the generated client. */
export type {
  ApplicationAttempt,
  ApplyRecipe,
  ApprovedAnswer,
  AppSettings,
  CandidateCV,
  CandidateProfile,
  ExecutionRun,
  Job,
  JobPosting,
  JobScore,
  PipelineEvent,
  PostingMatch,
  ProfileImport,
  RoleCv,
  SavedSkill,
  ScrapeQueue,
  SearchQuery,
  SourceExecution,
  SystemSettings,
  UserJob,
  UserSettings,
} from './generated/client';
export * from './generated/enums';
export * from './profile-proposal';
export * from './role-cv';
/**
 * The generated namespace, re-exported for its raw-SQL builders (`Prisma.sql`,
 * `Prisma.join`, `Prisma.Sql`). Everything an application normally needs is already exposed
 * under a domain name above; this is the escape hatch for the queries the fluent API
 * cannot express, a recursive CTE being the one that forced it.
 */
export { Prisma, PrismaClient };

/**
 * The client handed to a `$transaction` callback: everything except transaction control.
 * Exported so callers can type a function that takes "either the client or a transaction"
 * without importing Prisma's internal namespace.
 */
export type TransactionClient = Prisma.TransactionClient;

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL is not set. Call loadWorkspaceEnv() at startup, or set it in the environment.',
    );
  }

  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    // Prisma's defaults (2s to acquire a connection, 5s to run) are short, and
    // a busy machine can exceed them while verdicts are being saved. The work being protected here is
    // expensive — each verdict already cost subscription quota — so waiting longer for a
    // connection beats throwing away a result that cannot be cheaply reproduced.
    transactionOptions: { maxWait: 15_000, timeout: 30_000 },
  });
}

function getClient(): PrismaClient {
  if (!globalForPrisma.prisma) {
    globalForPrisma.prisma = createClient();
  }
  return globalForPrisma.prisma;
}

/**
 * The shared client, constructed on first use rather than on import.
 *
 * Laziness matters for two reasons. ESM hoists imports, so an eagerly-constructed client
 * would read DATABASE_URL before the importing module had a chance to load the .env —
 * import order would silently decide whether the process starts. And a module that opens
 * a connection pool merely by being imported makes every consumer pay for it, including
 * the ones that only wanted a type.
 *
 * The globalThis cache survives Next.js hot reload, which re-evaluates modules on every
 * save and would otherwise open a new pool until Postgres refuses connections.
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, property, _receiver) {
    const client = getClient();
    const value = Reflect.get(client, property, client) as unknown;
    return typeof value === 'function' ? value.bind(client) : value;
  },
  has: (_target, property) => property in getClient(),
  ownKeys: () => Reflect.ownKeys(getClient()),
  getOwnPropertyDescriptor: (_target, property) =>
    Reflect.getOwnPropertyDescriptor(getClient(), property),
});

/** The AppSettings table holds exactly one row, pinned to this id. */
export const APP_SETTINGS_ID = 'singleton';

/** The SystemSettings table holds exactly one row, pinned to this id. */
export const SYSTEM_SETTINGS_ID = 'singleton';

/** Whether a write failed on a unique constraint or index (Prisma P2002). */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
