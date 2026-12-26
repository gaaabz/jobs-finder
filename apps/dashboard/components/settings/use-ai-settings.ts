'use client';

import type { DesktopAiSettings } from '@jobs-finder/database/desktop-ai';
import { useRouter } from 'next/navigation';
import { useOptimistic, useState, useTransition } from 'react';
import { updateDesktopAiSettings, updateFavoriteModels } from '@/lib/settings/actions';
import type { DesktopScoringSettings } from '@/lib/settings/queries';

const FAILED = 'Could not save the model. Try again.';

export function useAiSettings(settings: DesktopScoringSettings) {
  const router = useRouter();
  const [ai, showAi] = useOptimistic(settings.ai);
  const [favorites, showFavorites] = useOptimistic(settings.favorites);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, startSaving] = useTransition();

  const run = (
    show: () => void,
    action: () => Promise<{ ok: true } | { ok: false; message: string }>,
    done: () => void = () => undefined,
  ) => {
    setError(null);
    startSaving(async () => {
      show();
      const result = await action().catch(() => null);
      startSaving(() => {
        if (result?.ok) {
          done();
          router.refresh();
        } else setError(result?.message ?? FAILED);
      });
    });
  };

  return {
    ai,
    favorites,
    error,
    saved,
    saving,
    save(next: DesktopAiSettings, done?: () => void) {
      setSaved(false);
      run(
        () => showAi(next),
        () => updateDesktopAiSettings(next),
        () => {
          setSaved(true);
          done?.();
        },
      );
    },
    toggleFavorite(key: string) {
      const next = favorites.includes(key)
        ? favorites.filter((other) => other !== key)
        : [...favorites, key];
      run(
        () => showFavorites(next),
        () => updateFavoriteModels(next),
      );
    },
  };
}
