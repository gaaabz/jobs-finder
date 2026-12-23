import 'server-only';
import { headers } from 'next/headers';
import { cache } from 'react';
import { prisma } from '@/lib/db';
import { resolveDesktopUser } from '@/lib/desktop-session-core';
import { createSessionGuards, type SessionUser } from '@/lib/session-core';

export type { SessionUser };

export const getCurrentUser = cache(
  async (): Promise<SessionUser | null> =>
    resolveDesktopUser({
      env: process.env,
      headers: await headers(),
      findUser: (id) =>
        prisma.user.findUnique({
          where: { id },
          select: { id: true, email: true, name: true },
        }),
    }),
);

export const { requireUser, requireRouteUser } = createSessionGuards({
  getUser: getCurrentUser,
  noUser: () => {
    throw new Error('The local user is not available.');
  },
});
