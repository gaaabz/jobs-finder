export const MAX_CV_BYTES = 5 * 1024 * 1024;
export const KINDS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li'] as const;
export const FORMATS = ['pdf', 'docx', 'html'] as const;

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export interface Block {
  kind: (typeof KINDS)[number];
  runs: Run[];
  ordered?: boolean;
}

export interface VersionInfo {
  id: string;
  name: string;
  createdAt: string;
  format: (typeof FORMATS)[number];
}

export interface Version extends VersionInfo {
  blocks: Block[];
  text: string;
}

export class CvError extends Error {}
