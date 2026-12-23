'use server';

import type { SourceName } from '@jobs-finder/database';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { formatSource } from '@/lib/format';
import { validatePatch } from '@/lib/profile/update';
import { requireUser } from '@/lib/session';
import {
  findLocation,
  isKeywordsRequired,
  isRegisteredSearchSource,
  isSourcingUnitKey,
  mergeSourcingUnitIntoExtraParams,
  recencyToSeconds,
  sourcingUnitToExtraValue,
  supportsSourcingUnit,
} from './options';

/**
 * What a "Save" submit carries, regardless of source. One flat shape covers every
 * field either registered dialog uses (LinkedIn: keywords, location, recency; Somewhere
 * adds `sourcingUnit`, D6). A source without a given field simply never submits it —
 * `supportsSourcingUnit` (./options.ts) is what decides whether it is read.
 */
export interface SearchFormInput {
  source: SourceName;
  keywords: string;
  locationKey: string;
  recency: string;
  sourcingUnit?: string;
  excludedCompanies?: string[];
}

export type SaveSearchResult = { ok: true } | { ok: false; message: string };

export async function readExcludedCompanies(): Promise<string[] | null> {
  const user = await requireUser();
  const profile = await prisma.candidateProfile.findFirst({
    where: { userId: user.id, isActive: true },
    select: { excludedCompanies: true },
  });
  return profile?.excludedCompanies ?? null;
}

/**
 * Validates against the server-side allowlist (never the client), upserts one enabled
 * SearchQuery for the source. It never queues a run; "Run search" does that.
 *
 * The source check runs first and rejects anything without a registered SourceSearchConfig
 * — not just an unrecognized location — because a source with no config has no honest
 * dialog to have submitted this in the first place (see ./options.ts REGISTERED_SEARCH_SOURCES).
 */
export async function saveSearch(input: SearchFormInput): Promise<SaveSearchResult> {
  const user = await requireUser();
  if (!isRegisteredSearchSource(input.source)) {
    return {
      ok: false,
      message: `${formatSource(input.source)} has no registered search dialog yet. Nothing was saved.`,
    };
  }

  const keywords = input.keywords.trim();
  if (isKeywordsRequired(input.source) && keywords.length === 0) {
    return { ok: false, message: 'Keywords are required. Nothing was saved.' };
  }

  const location = findLocation(input.source, input.locationKey);
  if (location === null) {
    return {
      ok: false,
      message: 'That location is not available for this source. Nothing was saved.',
    };
  }
  const { geoId, locationLabel } = location;

  // Somewhere exposes no posting date and Howdy and Strider postings are evergreen, so recency is never stored.
  const usesRecency =
    input.source !== 'SOMEWHERE' && input.source !== 'HOWDY' && input.source !== 'STRIDER';
  const postedWithinSeconds = usesRecency ? recencyToSeconds(input.recency) : null;
  if (postedWithinSeconds === undefined) {
    return { ok: false, message: 'That recency option is not valid. Nothing was saved.' };
  }

  // Only sources whose dialog has the sourcing-unit toggle (Somewhere, D6) validate and
  // touch it; LinkedIn's extraParams is never read or written here, exactly as before.
  let isSourcingUnit: boolean | undefined;
  if (supportsSourcingUnit(input.source)) {
    const sourcingUnitKey = input.sourcingUnit ?? 'any';
    if (!isSourcingUnitKey(sourcingUnitKey)) {
      return { ok: false, message: 'That sourcing-unit option is not valid. Nothing was saved.' };
    }
    isSourcingUnit = sourcingUnitToExtraValue(sourcingUnitKey);
  }

  const exclusions = validatePatch(
    input.excludedCompanies === undefined ? {} : { excludedCompanies: input.excludedCompanies },
  );
  if (!exclusions.ok) {
    return { ok: false, message: 'The excluded companies are not valid. Nothing was saved.' };
  }
  const { excludedCompanies } = exclusions.value;

  const name = queryName(
    input.source,
    keywords,
    locationLabel,
    usesRecency ? input.recency : 'any',
  );

  try {
    const existing = await prisma.searchQuery.findFirst({
      where: { userId: user.id, source: input.source },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, extraParams: true },
    });

    // Merges only `isSourcingUnit` into whatever `extraParams` this query already had
    // (e.g. a hand-set `industries`), for both branches below; `undefined` means this
    // source has no sourcing-unit field and `extraParams` must not be touched at all.
    const extraParams = supportsSourcingUnit(input.source)
      ? mergeSourcingUnitIntoExtraParams(existing?.extraParams, isSourcingUnit)
      : undefined;

    if (excludedCompanies !== undefined) {
      await prisma.candidateProfile.updateMany({
        where: { userId: user.id, isActive: true },
        data: { excludedCompanies },
      });
    }

    if (existing === null) {
      // Create-only defaults: fields this dialog never edits start empty rather than
      // inheriting anything, and never get touched again by the update branch below.
      await prisma.searchQuery.create({
        data: {
          userId: user.id,
          source: input.source,
          name,
          keywords,
          geoId,
          locationLabel,
          postedWithinSeconds,
          workModes: [],
          seniorities: [],
          employmentTypes: [],
          enabled: true,
          ...(extraParams !== undefined ? { extraParams } : {}),
        },
      });
    } else {
      // No `workModes`/`seniorities`/`employmentTypes` here on purpose: omitted fields are
      // left untouched by Prisma's partial update, so a save never clobbers what the
      // dialog does not edit (scoped-search-runs spec, "Update preserves unedited fields").
      await prisma.searchQuery.update({
        where: { id: existing.id },
        data: {
          name,
          keywords,
          geoId,
          locationLabel,
          postedWithinSeconds,
          enabled: true,
          ...(extraParams !== undefined ? { extraParams } : {}),
        },
      });
    }

    revalidatePath('/');
    revalidatePath('/profile');
    revalidatePath('/runs');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not save the search: ${detail}. Retry.` };
  }

  return { ok: true };
}

/**
 * Auto-generated, regenerated on every save (D3) — there is no name input in v1. Mirrors
 * the convention of em-dash-joined segments; an unset location or an
 * unfiltered recency contributes nothing rather than a segment that reads as a value.
 */
function queryName(
  source: SourceName,
  keywords: string,
  locationLabel: string | null,
  recencyKey: string,
): string {
  const segments = [keywords.length > 0 ? capitalize(keywords) : formatSource(source)];
  if (locationLabel !== null) segments.push(locationLabel);
  if (recencyKey !== 'any') segments.push(`last ${recencyKey}`);
  return segments.join(' — ');
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
