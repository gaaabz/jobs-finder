export interface AppUpdate {
  status: 'none' | 'available' | 'downloading' | 'ready' | 'installing';
  version: string;
  percent: number;
  problem: 'download' | 'sending' | 'install' | null;
}

export interface AppVersion {
  version: string;
  updates: boolean;
}
