import type { SourceName } from '@jobs-finder/database';

export const AUTOMATIC = 'automatic';

export function searchSettingsHref(target?: SourceName | typeof AUTOMATIC): string {
  return target ? `/searches?open=${target}` : '/searches';
}
