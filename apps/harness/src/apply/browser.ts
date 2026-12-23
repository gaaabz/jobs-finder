import {
  APPLY_ATTENTION,
  APPLY_REQUEST,
  APPLY_RESPONSE,
  type ApplyAttention,
  type ApplyCommand,
  type ApplyCommands,
  type ApplyRequest,
  type ApplyResponse,
} from '@jobs-finder/database/apply-browser';

const TIMEOUT_MS = 90_000;

export type ApplyBrowser = <K extends ApplyCommand>(
  command: K,
  args: ApplyCommands[K]['args'],
) => Promise<ApplyCommands[K]['result']>;

export type ApplyBrowsers = (attemptId: string) => ApplyBrowser;

export function askForUser(attention: Omit<ApplyAttention, 'type'>): void {
  process.send?.({ type: APPLY_ATTENTION, ...attention } satisfies ApplyAttention);
}

export function connectApplyBrowser(): ApplyBrowsers | null {
  if (!process.send) return null;
  const waiting = new Map<number, (response: ApplyResponse) => void>();
  let last = 0;
  process.on('message', (message) => {
    const response = message as ApplyResponse | null;
    if (response?.type !== APPLY_RESPONSE) return;
    waiting.get(response.id)?.(response);
  });

  return (attemptId) => (command, args) =>
    new Promise((resolve, reject) => {
      last += 1;
      const id = last;
      const done = (response: ApplyResponse): void => {
        clearTimeout(timer);
        waiting.delete(id);
        if (response.ok) resolve(response.result as never);
        else reject(new Error(response.error));
      };
      const timeout: ApplyResponse = {
        type: APPLY_RESPONSE,
        id,
        ok: false,
        error: 'The browser did not answer',
      };
      const timer = setTimeout(() => done(timeout), TIMEOUT_MS);
      waiting.set(id, done);
      process.send?.({ type: APPLY_REQUEST, id, attemptId, command, args } satisfies ApplyRequest);
    });
}
