import type { AppUpdate } from '@jobs-finder/database/app-update';
import type { AppUpdater } from 'electron-updater';

const FIRST_CHECK_MS = 15_000;
const CHECK_INTERVAL_MS = 60 * 60_000;

export type Updater = Pick<
  AppUpdater,
  | 'autoDownload'
  | 'autoInstallOnAppQuit'
  | 'disableDifferentialDownload'
  | 'checkForUpdates'
  | 'downloadUpdate'
  | 'on'
>;

interface UpdateHooks {
  publish(state: AppUpdate): void;
  isSending(): Promise<boolean>;
  install(): void;
}

export function createUpdates(updater: Updater, hooks: UpdateHooks) {
  let state: AppUpdate = { status: 'none', version: '', percent: 0, problem: null };
  const set = (change: Partial<AppUpdate>): void => {
    state = { ...state, ...change };
    hooks.publish(state);
  };
  const waiting = (): boolean => state.status === 'none' || state.status === 'available';

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableDifferentialDownload = true;
  updater.on('update-available', ({ version }) => {
    if (waiting()) set({ status: 'available', version, problem: null });
  });
  updater.on('download-progress', ({ percent }) => {
    const whole = Math.floor(percent);
    if (state.status === 'downloading' && whole !== state.percent) set({ percent: whole });
  });

  const check = async (): Promise<boolean> => {
    if (!waiting()) return true;
    return updater.checkForUpdates().then(
      () => true,
      () => false,
    );
  };

  return {
    check,
    read: (): AppUpdate => state,
    start(): void {
      setTimeout(() => void check(), FIRST_CHECK_MS);
      setInterval(() => void check(), CHECK_INTERVAL_MS);
    },
    async act(): Promise<void> {
      if (state.status === 'available') {
        set({ status: 'downloading', percent: 0, problem: null });
        try {
          await updater.downloadUpdate();
          set({ status: 'ready' });
        } catch {
          set({ status: 'available', problem: 'download' });
        }
      } else if (state.status === 'ready') {
        set({ status: 'installing', problem: null });
        try {
          if (await hooks.isSending()) set({ status: 'ready', problem: 'sending' });
          else hooks.install();
        } catch {
          set({ status: 'ready', problem: 'install' });
        }
      }
    },
  };
}
