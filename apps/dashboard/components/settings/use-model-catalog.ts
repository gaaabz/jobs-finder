'use client';

import type { DesktopProviderCatalogEntry } from '@jobs-finder/database/desktop-ai';
import { useCallback, useEffect, useState } from 'react';

export interface ModelCatalog {
  entries: DesktopProviderCatalogEntry[] | null;
  loading: boolean;
  failed: boolean;
  reload(refresh?: boolean): Promise<void>;
}

export function useModelCatalog(): ModelCatalog {
  const [entries, setEntries] = useState<DesktopProviderCatalogEntry[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const response = await fetch(`/api/desktop/models${refresh ? '?refresh=1' : ''}`);
      if (!response.ok) throw new Error(String(response.status));
      setEntries(await response.json());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  return { entries, loading, failed, reload };
}
