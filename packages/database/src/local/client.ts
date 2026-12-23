import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/client';

export function createLocalClient(connectionString: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    log: ['error'],
    transactionOptions: { maxWait: 15_000, timeout: 120_000 },
  });
}
