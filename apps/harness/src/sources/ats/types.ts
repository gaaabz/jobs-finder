import type { AtsProvider } from '@jobs-finder/database';
import type { RawJob } from '../types';

export interface AtsBoardRef {
  provider: AtsProvider;
  slug: string;
  name: string;
}

/**
 * A board entry with just what the filters need; `build` does the expensive description
 * conversion only for postings that survive them.
 */
export interface AtsPosting {
  title: string;
  /** Every location the posting lists, one entry per place. */
  locations: string[];
  /** The provider's own remote flag, when it has one. */
  remote?: boolean;
  publishedAt?: Date;
  build(): RawJob;
}
