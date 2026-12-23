export const STRIDER_ORIGIN = 'https://www.onstrider.com';
export const STRIDER_JOBS_URL = `${STRIDER_ORIGIN}/jobs`;
export const STRIDER_ID_PREFIX = 'STRIDER:';
export const STRIDER_SEGMENT_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*-([0-9a-f]{8})$/;

export function isOfficialUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === STRIDER_ORIGIN && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}
