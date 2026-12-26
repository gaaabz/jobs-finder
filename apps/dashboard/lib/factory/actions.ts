'use server';

import { readLatestRun } from '@/lib/runs/actions';
import type { RunProgress } from '@/lib/runs/types';
import { requireUser } from '@/lib/session';
import {
  readBestJobs,
  readDescription,
  readFactoryJobsById,
  readFactorySettings,
} from './snapshot';
import type { FactoryJob, FactorySettings } from './types';

const MAX_IDS = 100;

/** Fresh rows for jobs a live event just changed; events carry ids, not the full verdict. */
export async function readFactoryJobs(ids: string[]): Promise<FactoryJob[]> {
  await requireUser();
  return readFactoryJobsById(ids.slice(0, MAX_IDS));
}

export async function readJobDescription(jobId: string): Promise<string | null> {
  return readDescription(jobId);
}

export async function readMoreGoodJobs(): Promise<FactoryJob[]> {
  await requireUser();
  return readBestJobs();
}

export async function readActiveRun(): Promise<RunProgress | null> {
  await requireUser();
  return readLatestRun();
}

/** The scoring toggles as stored, so an open factory follows changes made elsewhere. */
export async function readScoringSettings(): Promise<FactorySettings> {
  await requireUser();
  return readFactorySettings();
}
