import { mock } from 'node:test';
import { createSessionGuards, type SessionUser } from './session-core';

/**
 * Lets a test import the real server modules (actions, readers, the SSE route) against an
 * in-memory database and a chosen user. Import this file before the module under
 * test and import that module dynamically.
 */
export const world: {
  prisma: Record<string, unknown>;
  user: SessionUser | null;
  listener: { onEvents?: (events: never[]) => void; onResync?: () => void };
} = { prisma: {}, user: null, listener: {} };

export function signIn(id: string): void {
  world.user = { id, email: `${id}@example.test`, name: id };
}

const guards = createSessionGuards({
  getUser: async () => world.user,
  noUser: () => {
    throw new Error('no-user');
  },
});

mock.module('server-only', { namedExports: {} });
mock.module('next/cache', { namedExports: { revalidatePath: () => undefined } });
mock.module('@/lib/db', {
  namedExports: { prisma: new Proxy({}, { get: (_target, key) => world.prisma[key as string] }) },
});
mock.module('@/lib/session', { namedExports: guards });
mock.module('@/lib/factory/listener', {
  namedExports: {
    subscribeToPipelineEvents: (handlers: (typeof world)['listener']) => {
      world.listener = handlers;
      return () => undefined;
    },
  },
});
