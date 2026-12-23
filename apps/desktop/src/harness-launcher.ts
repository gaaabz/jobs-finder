import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SHUTDOWN_MESSAGE } from './protocol';

const requestStop = (): void => {
  process.emit('SIGTERM', 'SIGTERM');
};

process.on('message', (message) => {
  if (message === SHUTDOWN_MESSAGE) requestStop();
});
process.on('disconnect', requestStop);

const entry = join(dirname(fileURLToPath(import.meta.url)), 'index.mjs');
await import(pathToFileURL(entry).href);
