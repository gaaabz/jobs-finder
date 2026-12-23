export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export interface SessionDeps {
  getUser: () => Promise<SessionUser | null>;
  noUser: () => never;
}

export type RouteUser = { ok: true; user: SessionUser } | { ok: false; response: Response };

export function createSessionGuards(deps: SessionDeps) {
  async function requireUser(): Promise<SessionUser> {
    const user = await deps.getUser();
    return user ?? deps.noUser();
  }

  async function requireRouteUser(): Promise<RouteUser> {
    const user = await deps.getUser();
    if (!user) return { ok: false, response: new Response('Unauthorized', { status: 401 }) };
    return { ok: true, user };
  }

  return { requireUser, requireRouteUser };
}
