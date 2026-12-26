'use client';

import type { DesktopProviderCatalogEntry } from '@jobs-finder/database/desktop-ai';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

export interface ModelCatalog {
  entries: DesktopProviderCatalogEntry[] | null;
  loading: boolean;
  failed: boolean;
  reload(refresh?: boolean): Promise<void>;
}

let latest: DesktopProviderCatalogEntry[] | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useModelCatalog(active = true): ModelCatalog {
  const entries = useSyncExternalStore(
    subscribe,
    () => latest,
    () => null,
  );
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const response = await fetch(`/api/desktop/models${refresh ? '?refresh=1' : ''}`);
      if (!response.ok) throw new Error(String(response.status));
      latest = await response.json();
      for (const listener of listeners) listener();
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void reload();
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active, reload]);

  return { entries, loading, failed, reload };
}
