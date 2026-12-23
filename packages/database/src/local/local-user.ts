import type { Prisma, PrismaClient, User } from '../generated/client';

export const LOCAL_USER = {
  id: 'local-user',
  name: 'Local user',
  email: 'local@jobs-finder.invalid',
} as const;

export function ensureLocalUser(client: PrismaClient): Prisma.PrismaPromise<User> {
  return client.user.upsert({
    where: { id: LOCAL_USER.id },
    update: {},
    create: {
      id: LOCAL_USER.id,
      name: LOCAL_USER.name,
      email: LOCAL_USER.email,
    },
  });
}
