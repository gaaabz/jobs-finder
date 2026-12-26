import { PROFILE_STATE, type ProfileState, type ScoringHold } from './types';

export const PROFILE_HREF = '/welcome';

export interface ScoringGate {
  profile: ProfileState;
  paused: boolean;
  pausedByAdmin: boolean;
}

export interface ProcessingInput extends ScoringGate {
  cardsPending: number;
  scoringInFlight: boolean;
  backlog: number;
}

export interface ProfileNotice {
  message: string;
  action: string;
  href: string;
}

export function scoringCanStart(gate: ScoringGate): boolean {
  return gate.profile === PROFILE_STATE.ACTIVE && !gate.paused && !gate.pausedByAdmin;
}

export function isProcessing(input: ProcessingInput): boolean {
  return (
    input.cardsPending > 0 || input.scoringInFlight || (scoringCanStart(input) && input.backlog > 0)
  );
}

export function awaitingProfile(input: ScoringGate & { backlog: number }): boolean {
  return (
    input.profile !== PROFILE_STATE.ACTIVE &&
    input.backlog > 0 &&
    !input.paused &&
    !input.pausedByAdmin
  );
}

export function holdNotice(hold: ScoringHold, time: string): ProfileNotice {
  return hold.reason === 'QUOTA'
    ? {
        message: `Your AI plan has no usage left. Scoring tries again at ${time}.`,
        action: 'Use another model',
        href: '/settings',
      }
    : {
        message: `Scoring failed several times. It tries again at ${time}.`,
        action: 'Check your model',
        href: '/settings',
      };
}

export function profileNotice(profile: ProfileState, backlog: number): ProfileNotice | null {
  if (profile === PROFILE_STATE.ACTIVE) return null;
  const subject = profile === PROFILE_STATE.MISSING ? 'No CV yet' : 'No active profile';
  const action = profile === PROFILE_STATE.MISSING ? 'Add your CV' : 'Set up your profile';
  const message =
    backlog > 0
      ? `${subject}: ${backlog} queued ${backlog === 1 ? 'job waits' : 'jobs wait'} for scoring.`
      : `${subject}: scoring starts once a profile is active.`;
  return { message, action, href: PROFILE_HREF };
}
