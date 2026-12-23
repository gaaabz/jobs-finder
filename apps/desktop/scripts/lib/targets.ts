import { join } from 'node:path';
import { PRODUCT_NAME, RELEASE_DIR } from './paths';

export const NATIVE_PLATFORMS = ['win32', 'darwin', 'linux'] as const;

export type NativePlatform = (typeof NATIVE_PLATFORMS)[number];

export function isNativePlatform(value: string): value is NativePlatform {
  return (NATIVE_PLATFORMS as readonly string[]).includes(value);
}

export function assertNativeTarget(args: readonly string[]): void {
  for (const arg of args) {
    const match = /^--(platform|arch)(?:=(.*))?$/.exec(arg);
    if (!match) continue;
    const actual = match[1] === 'platform' ? process.platform : process.arch;
    if (match[2] !== actual) {
      throw new Error(
        `Only the native target (${process.platform}-${process.arch}) is built; ${arg} is not supported.`,
      );
    }
  }
  if (!isNativePlatform(process.platform)) {
    throw new Error(`Unsupported host platform: ${process.platform}`);
  }
}

export function packageDirName(platform: string, arch: string): string {
  return `${PRODUCT_NAME}-${platform}-${arch}`;
}

export function packagedExecutable(
  platform: string,
  arch: string,
  releaseDir = RELEASE_DIR,
): string {
  const root = join(releaseDir, packageDirName(platform, arch));
  if (platform === 'win32') return join(root, `${PRODUCT_NAME}.exe`);
  if (platform === 'darwin') {
    return join(root, `${PRODUCT_NAME}.app`, 'Contents', 'MacOS', PRODUCT_NAME);
  }
  return join(root, PRODUCT_NAME);
}

export function packagedAppDir(platform: string, arch: string, releaseDir = RELEASE_DIR): string {
  const root = join(releaseDir, packageDirName(platform, arch));
  if (platform === 'darwin') {
    return join(root, `${PRODUCT_NAME}.app`, 'Contents', 'Resources', 'app');
  }
  return join(root, 'resources', 'app');
}
