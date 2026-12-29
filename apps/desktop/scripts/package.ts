import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { FuseV1Options, FuseVersion, flipFuses } from '@electron/fuses';
import { type OfficialPlatform, packager, type SupportedArch } from '@electron/packager';
import {
  APP_ID,
  DESKTOP_DIR,
  PRODUCT_NAME,
  RELEASE_DIR,
  STAGE_APP_DIR,
  UPDATE_CONFIG,
  WINDOWS_ICON,
} from './lib/paths';
import { auditTree } from './lib/stage-fs';
import { assertNativeTarget, packagedAppDir, packagedExecutable } from './lib/targets';

async function main(): Promise<void> {
  assertNativeTarget(process.argv.slice(2));
  if (!existsSync(join(STAGE_APP_DIR, 'package.json'))) {
    throw new Error('Nothing staged. Run "pnpm desktop:build" first.');
  }
  const electron = createRequire(join(DESKTOP_DIR, 'package.json'))('electron/package.json') as {
    version: string;
  };

  const outputs = await packager({
    dir: STAGE_APP_DIR,
    out: RELEASE_DIR,
    name: PRODUCT_NAME,
    appBundleId: APP_ID,
    ...(process.platform === 'win32' ? { icon: WINDOWS_ICON } : {}),
    platform: process.platform as OfficialPlatform,
    arch: process.arch as SupportedArch,
    electronVersion: electron.version,
    overwrite: true,
    asar: false,
    extraResource: UPDATE_CONFIG,
    prune: false,
    derefSymlinks: true,
    quiet: true,
  });

  await flipFuses(packagedExecutable(process.platform, process.arch), {
    version: FuseVersion.V1,
    [FuseV1Options.EnableCookieEncryption]: true,
  });

  const appDir = packagedAppDir(process.platform, process.arch);
  const findings = await auditTree(appDir);
  if (findings.length > 0) {
    throw new Error(
      `The package is not clean:\n${findings.map((f) => `  ${f.reason}: ${f.path}`).join('\n')}`,
    );
  }
  console.log(`packaged ${outputs.join(', ')}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
