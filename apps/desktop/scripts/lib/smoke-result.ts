export const SMOKE_PREFIX = 'JOBS_FINDER_SMOKE ';

export interface SmokeReport {
  origin: string;
  url: string;
  title: string;
  bodyLength: number;
  isolation: string;
  withoutToken: number;
  wrongToken: number;
  freshInstall: boolean;
  appliedMigrations: number;
  localUser: string;
  harnessReady: boolean;
  harnessRunning: boolean;
  serverRunning: boolean;
  userData: string;
}

export function parseSmokeReport(output: string): SmokeReport | null {
  const line = output
    .split(/\r?\n/)
    .reverse()
    .find((candidate) => candidate.startsWith(SMOKE_PREFIX));
  if (line === undefined) return null;
  try {
    return JSON.parse(line.slice(SMOKE_PREFIX.length)) as SmokeReport;
  } catch {
    return null;
  }
}

export function smokeProblems(report: SmokeReport, userDataDir: string): string[] {
  const problems: string[] = [];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(report.origin)) problems.push('origin is not loopback');
  if (!report.url.startsWith(`${report.origin}/`)) problems.push('window left the origin');
  if (report.withoutToken !== 403) problems.push('request without token was not rejected');
  if (report.wrongToken !== 403) problems.push('request with a wrong token was not rejected');
  if (report.isolation !== 'undefined,undefined,undefined') problems.push('renderer exposes Node');
  if (report.bodyLength <= 0) problems.push('the page rendered no content');
  if (!report.freshInstall) problems.push('database was not a fresh install');
  if (report.appliedMigrations <= 0) problems.push('no migrations were applied');
  if (report.localUser !== 'local-user') problems.push('local user missing');
  if (!report.harnessReady || !report.harnessRunning) problems.push('harness is not running');
  if (!report.serverRunning) problems.push('server is not running');
  if (report.userData.toLowerCase() !== userDataDir.toLowerCase()) {
    problems.push('userData is not the isolated directory');
  }
  return problems;
}
