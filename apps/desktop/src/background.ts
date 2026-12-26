import { readFileSync, writeFileSync } from 'node:fs';
import type { BackgroundState } from '@jobs-finder/database/background';

export const BACKGROUND_FLAG = '--background';

export interface LoginItem {
  read(): boolean;
  write(open: boolean): void;
}

export interface BackgroundDeps {
  file: string;
  loginItem: LoginItem | null;
  onKeepRunning(keep: boolean): void;
}

function readKeepRunning(file: string): boolean {
  try {
    return (
      (JSON.parse(readFileSync(file, 'utf8')) as Partial<BackgroundState>).keepRunning === true
    );
  } catch {
    return false;
  }
}

export function createBackground({ file, loginItem, onKeepRunning }: BackgroundDeps) {
  let keepRunning = readKeepRunning(file);
  if (keepRunning) onKeepRunning(true);

  const read = (): BackgroundState => ({
    keepRunning,
    openAtLogin: loginItem?.read() ?? null,
  });

  return {
    read,
    set(change: unknown): BackgroundState {
      const next = (change ?? {}) as Partial<Record<keyof BackgroundState, unknown>>;
      if (typeof next.keepRunning === 'boolean' && next.keepRunning !== keepRunning) {
        writeFileSync(file, JSON.stringify({ keepRunning: next.keepRunning }));
        keepRunning = next.keepRunning;
        onKeepRunning(keepRunning);
        if (!keepRunning && loginItem?.read()) loginItem.write(false);
      }
      if (typeof next.openAtLogin === 'boolean' && keepRunning) loginItem?.write(next.openAtLogin);
      return read();
    },
  };
}
