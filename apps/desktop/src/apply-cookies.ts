import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import type { Cookie, CookiesSetDetails, Session } from 'electron';

export function sameCookie({
  domain = '',
  hostOnly,
  path = '/',
  session: _session,
  ...cookie
}: Cookie): CookiesSetDetails {
  return {
    ...cookie,
    path,
    url: `https://${domain.replace(/^\./, '')}${path}`,
    ...(hostOnly ? {} : { domain }),
  };
}

export async function encryptSavedCookies({ cookies }: Session, marker: string): Promise<void> {
  if (existsSync(marker)) return;
  const saved = (await cookies.get({})).filter((cookie) => !cookie.session);
  const written = await Promise.allSettled(saved.map((cookie) => cookies.set(sameCookie(cookie))));
  await cookies.flushStore();
  if (written.every(({ status }) => status === 'fulfilled')) await writeFile(marker, '');
}
