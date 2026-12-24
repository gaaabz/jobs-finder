import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DESKTOP_DIR = fileURLToPath(new URL('../../', import.meta.url));
export const REPO_ROOT = join(DESKTOP_DIR, '..', '..');
export const DASHBOARD_DIR = join(REPO_ROOT, 'apps', 'dashboard');
export const HARNESS_DIR = join(REPO_ROOT, 'apps', 'harness');
export const DATABASE_DIR = join(REPO_ROOT, 'packages', 'database');
export const STAGE_DIR = join(DESKTOP_DIR, 'stage');
export const STAGE_APP_DIR = join(STAGE_DIR, 'app');
export const RELEASE_DIR = join(DESKTOP_DIR, 'release');
export const WINDOWS_ICON = join(DESKTOP_DIR, 'assets', 'icon.ico');
export const UPDATE_CONFIG = join(DESKTOP_DIR, 'assets', 'app-update.yml');
export const PRODUCT_NAME = 'Jobs Finder';
export const APP_ID = 'app.jobsfinder.desktop';
