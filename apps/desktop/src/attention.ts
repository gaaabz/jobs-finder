import type { ApplyAttention } from '@jobs-finder/database/apply-browser';
import { type BrowserWindow, Notification } from 'electron';

export function createAttention(owner: BrowserWindow, focus: () => void, canNotify: () => boolean) {
  const shown = new Map<string, Notification>();
  const tell = (attemptId: string, open: boolean): void => {
    if (!owner.isDestroyed()) owner.webContents.send('apply:attention', { attemptId, open });
  };
  owner.on('focus', () => owner.flashFrame(false));

  return ({ attemptId, title, body }: ApplyAttention, watching: boolean): void => {
    if (owner.isDestroyed()) return;
    tell(attemptId, false);
    if (watching) return;
    if (!owner.isFocused()) owner.flashFrame(true);
    if (!canNotify()) return;
    shown.get(attemptId)?.close();
    const notification = new Notification({ title, body, silent: true });
    shown.set(attemptId, notification);
    notification.on('click', () => {
      focus();
      tell(attemptId, true);
    });
    notification.show();
  };
}
