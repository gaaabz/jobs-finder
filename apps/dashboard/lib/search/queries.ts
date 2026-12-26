import 'server-only';
import type { SourceName } from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/session';
import {
  locationKeyFromStored,
  type SourcingUnitKey,
  sourcingUnitKeyFromExtraParams,
} from './options';
import { readSchedules, type SavedSchedule } from './schedules';

export interface AutomaticSearchesView {
  schedules: SavedSchedule[];
  searchPaused: boolean;
  notify: boolean;
}

export async function readAutomaticSearches(): Promise<AutomaticSearchesView> {
  const user = await requireUser();
  const [schedules, settings] = await Promise.all([
    readSchedules(prisma, user.id),
    prisma.userSettings.findUnique({
      where: { userId: user.id },
      select: { searchPaused: true, notifyNewJobs: true },
    }),
  ]);
  return {
    schedules,
    searchPaused: settings?.searchPaused ?? false,
    notify: settings?.notifyNewJobs ?? true,
  };
}

/**
 * What a dialog needs to prefill itself from the newest SearchQuery row for its source
 * (`updatedAt` desc) — D3's edit semantics: opening a dialog edits the one query that
 * source already has, rather than starting blank every time it is reopened.
 */
export interface SearchQueryPrefill {
  keywords: string;
  locationKey: string;
  postedWithinSeconds: number | null;
  /** Computed from `extraParams.isSourcingUnit`; 'any' for a source without this field. */
  sourcingUnit: SourcingUnitKey;
}

/**
 * The newest query per source, for every source passed in. A source with no saved query
 * yet is simply absent from the result, and the dialog falls back to its own defaults —
 * never a guess at what the user might have meant.
 */
export async function readSearchPrefills(
  sources: readonly SourceName[],
): Promise<Partial<Record<SourceName, SearchQueryPrefill>>> {
  const user = await requireUser();
  const rows = await Promise.all(
    sources.map((source) =>
      prisma.searchQuery.findFirst({
        where: { userId: user.id, source },
        orderBy: { updatedAt: 'desc' },
        select: {
          source: true,
          keywords: true,
          geoId: true,
          locationLabel: true,
          postedWithinSeconds: true,
          extraParams: true,
        },
      }),
    ),
  );

  const prefills: Partial<Record<SourceName, SearchQueryPrefill>> = {};
  for (const row of rows) {
    if (row === null) continue;
    prefills[row.source] = {
      keywords: row.keywords,
      locationKey: locationKeyFromStored(row.source, row.geoId, row.locationLabel),
      postedWithinSeconds: row.postedWithinSeconds,
      sourcingUnit: sourcingUnitKeyFromExtraParams(row.extraParams),
    };
  }
  return prefills;
}
