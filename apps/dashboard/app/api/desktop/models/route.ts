import { getDesktopProviderDefinitions } from '@jobs-finder/database/desktop-ai';
import { isDesktopMode } from '@/lib/desktop-session-core';
import { requireRouteUser } from '@/lib/session';
import { readDesktopProvider } from '@/lib/settings/desktop-settings';
import { discoverDesktopProviderCatalog } from '@/lib/settings/provider-discovery';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  if (!isDesktopMode(process.env)) return new Response(null, { status: 404, headers });
  const session = await requireRouteUser();
  if (!session.ok) return session.response;
  const stored = await readDesktopProvider(process.env);
  const catalog = await discoverDesktopProviderCatalog(
    getDesktopProviderDefinitions(stored.ok ? (stored.providers ?? []) : []),
    { env: process.env, refresh: new URL(request.url).searchParams.has('refresh') },
  );
  return Response.json(catalog, { headers });
}
