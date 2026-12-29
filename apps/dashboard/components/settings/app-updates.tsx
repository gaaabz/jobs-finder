'use client';

import type { AppUpdate, AppVersion } from '@jobs-finder/database/app-update';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { UpdateButton } from '@/components/update-button';
import { updateText } from '@/lib/app-update';

declare global {
  interface Window {
    readAppVersion?: () => Promise<AppVersion | null>;
    checkAppUpdate?: () => Promise<boolean>;
  }
}

const RESULTS = {
  idle: '',
  checking: '',
  latest: 'You have the latest version.',
  failed: 'Could not check for updates. Check your connection and try again.',
};

export function AppUpdates() {
  const [app, setApp] = useState<AppVersion | null>(null);
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  const [result, setResult] = useState<keyof typeof RESULTS>('idle');

  useEffect(() => {
    window.readAppVersion?.().then(setApp, () => null);
    return window.onAppUpdate?.(setUpdate);
  }, []);

  async function check() {
    setResult('checking');
    const checked = await window.checkAppUpdate?.().catch(() => false);
    setResult(checked ? 'latest' : 'failed');
  }

  if (!app) return null;
  const found = update !== null && update.status !== 'none';
  const checking = result === 'checking';
  return (
    <>
      <p>Installed version: {app.version}</p>
      {app.updates ? (
        <div className="flex flex-wrap items-center gap-3">
          {found ? (
            <UpdateButton />
          ) : (
            <Button variant="outline" disabled={checking} onClick={() => void check()}>
              {checking ? 'Checking…' : 'Check for updates'}
            </Button>
          )}
          <span role="status" className="text-sm text-muted-foreground">
            {found ? updateText(update).detail : RESULTS[result]}
          </span>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          This copy cannot update itself. Only the installed Windows app can.
        </p>
      )}
    </>
  );
}
