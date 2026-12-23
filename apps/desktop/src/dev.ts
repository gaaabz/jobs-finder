import { LOOPBACK_HOST } from './launch-env';

export const DEV_FLAG = '--dev';

export const DEV_SERVER = {
  SCRIPT: 'dev',
  HOST_FLAG: '-H',
  PORT_FLAG: '-p',
} as const;

export function isDevLaunch(argv: readonly string[]): boolean {
  return argv.includes(DEV_FLAG);
}

export function devServerArgs(nextBin: string, port: number): string[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid loopback port: ${port}`);
  }
  return [
    nextBin,
    DEV_SERVER.SCRIPT,
    DEV_SERVER.HOST_FLAG,
    LOOPBACK_HOST,
    DEV_SERVER.PORT_FLAG,
    String(port),
  ];
}
