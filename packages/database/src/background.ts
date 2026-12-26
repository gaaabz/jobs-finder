export const NEW_JOBS = 'jobs-finder:new-jobs';

export interface NewJobsNotice {
  type: typeof NEW_JOBS;
  count: number;
  best: string;
}

export interface BackgroundState {
  keepRunning: boolean;
  openAtLogin: boolean | null;
}
