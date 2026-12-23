import { isCvRole } from '@jobs-finder/database';
import { CV_POLICY, renderCv } from '@/lib/cv/export';
import { readRoleCvBlocks } from '@/lib/cv/role-cvs';
import { isDesktopMode } from '@/lib/desktop-session-core';
import { requireRouteUser } from '@/lib/session';

const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': `${CV_POLICY}; frame-ancestors 'none'; sandbox`,
  'Content-Type': 'text/html; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
};

export async function GET(request: Request) {
  const missing = new Response(null, { status: 404, headers });
  if (!isDesktopMode(process.env)) return missing;
  try {
    const session = await requireRouteUser();
    if (!session.ok) return new Response(null, { status: 401, headers });
    const query = new URL(request.url).searchParams;
    const role = query.get('role');
    if (query.size !== 1 || !isCvRole(role)) return missing;
    const blocks = await readRoleCvBlocks(session.user.id, role);
    return blocks ? new Response(renderCv(blocks), { headers }) : missing;
  } catch {
    return missing;
  }
}
