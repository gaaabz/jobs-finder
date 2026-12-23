import { type NextRequest, NextResponse } from 'next/server';
import { guardDesktopRequest } from '@/lib/desktop-session-core';

export function proxy(request: NextRequest) {
  return guardDesktopRequest(request, process.env) ?? NextResponse.next();
}

export const config = {
  matcher: ['/:path*'],
};
