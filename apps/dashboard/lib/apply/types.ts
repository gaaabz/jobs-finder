import type { ApplicationStatus } from '@jobs-finder/database';
import type { AttemptField } from '@jobs-finder/database/apply-browser';

export const APPLY_POLL_MS = 1_500;

export interface ApplicationView {
  id: string;
  jobId: string;
  title: string;
  company: string;
  status: ApplicationStatus;
  browserOpen: boolean;
  readyToSend: boolean;
  message: string | null;
  confirmation: string | null;
  fields: AttemptField[];
  createdAt: string;
}

export interface SavedAnswer {
  id: string;
  question: string;
  answer: string;
}

export interface ApplicationsView {
  autoApply: boolean;
  answersFile: string | null;
  items: ApplicationView[];
  answers: SavedAnswer[];
}
