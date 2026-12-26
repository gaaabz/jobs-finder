import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  awaitingProfile,
  holdNotice,
  isProcessing,
  PROFILE_HREF,
  profileNotice,
  scoringCanStart,
} from './scoring-gate';
import { PROFILE_STATE, type ProfileState } from './types';

const STATES: ProfileState[] = [
  PROFILE_STATE.ACTIVE,
  PROFILE_STATE.INACTIVE,
  PROFILE_STATE.MISSING,
];
const BOOLS = [false, true];

function legacyProcessing(input: {
  cardsPending: number;
  scoringInFlight: boolean;
  backlog: number;
  paused: boolean;
  pausedByAdmin: boolean;
}): boolean {
  return (
    input.cardsPending > 0 ||
    input.scoringInFlight ||
    (!input.paused && !input.pausedByAdmin && input.backlog > 0)
  );
}

describe('scoringCanStart', () => {
  it('needs an active profile and no pause of either kind', () => {
    assert.equal(scoringCanStart({ profile: 'active', paused: false, pausedByAdmin: false }), true);
    assert.equal(
      scoringCanStart({ profile: 'missing', paused: false, pausedByAdmin: false }),
      false,
    );
    assert.equal(
      scoringCanStart({ profile: 'inactive', paused: false, pausedByAdmin: false }),
      false,
    );
    assert.equal(scoringCanStart({ profile: 'active', paused: true, pausedByAdmin: false }), false);
    assert.equal(scoringCanStart({ profile: 'active', paused: false, pausedByAdmin: true }), false);
  });
});

describe('isProcessing', () => {
  it('is not processing eight queued jobs while there is no profile', () => {
    const base = {
      cardsPending: 0,
      scoringInFlight: false,
      backlog: 8,
      paused: false,
      pausedByAdmin: false,
    };
    assert.equal(isProcessing({ ...base, profile: 'missing' }), false);
    assert.equal(isProcessing({ ...base, profile: 'inactive' }), false);
    assert.equal(isProcessing({ ...base, profile: 'active' }), true);
  });

  it('keeps counting detail fetches and calls in flight without a profile', () => {
    const base = { backlog: 8, paused: false, pausedByAdmin: false, profile: 'missing' as const };
    assert.equal(isProcessing({ ...base, cardsPending: 2, scoringInFlight: false }), true);
    assert.equal(isProcessing({ ...base, cardsPending: 0, scoringInFlight: true }), true);
  });

  it('matches the previous rule for every input when a profile is active', () => {
    for (const paused of BOOLS)
      for (const pausedByAdmin of BOOLS)
        for (const scoringInFlight of BOOLS)
          for (const cardsPending of [0, 3])
            for (const backlog of [0, 8]) {
              const input = { cardsPending, scoringInFlight, backlog, paused, pausedByAdmin };
              assert.equal(
                isProcessing({ ...input, profile: 'active' }),
                legacyProcessing(input),
                JSON.stringify(input),
              );
            }
  });
});

describe('awaitingProfile', () => {
  it('is true only when queued jobs wait on a missing profile and nobody paused scoring', () => {
    const base = { backlog: 8, paused: false, pausedByAdmin: false };
    assert.equal(awaitingProfile({ ...base, profile: 'missing' }), true);
    assert.equal(awaitingProfile({ ...base, profile: 'inactive' }), true);
    assert.equal(awaitingProfile({ ...base, profile: 'active' }), false);
    assert.equal(awaitingProfile({ ...base, profile: 'missing', backlog: 0 }), false);
    assert.equal(awaitingProfile({ ...base, profile: 'missing', paused: true }), false);
    assert.equal(awaitingProfile({ ...base, profile: 'missing', pausedByAdmin: true }), false);
  });
});

describe('holdNotice', () => {
  it('says why scoring stopped, when it goes on and where to change the model', () => {
    const until = '2026-12-25T14:30:00.000Z';
    assert.equal(
      holdNotice({ reason: 'QUOTA', until }, '14:30').message,
      'Your AI plan has no usage left. Scoring tries again at 14:30.',
    );
    assert.equal(
      holdNotice({ reason: 'FAILURE', until }, '14:30').message,
      'Scoring failed several times. It tries again at 14:30.',
    );
    assert.equal(holdNotice({ reason: 'QUOTA', until }, '14:30').href, '/settings');
  });
});

describe('profileNotice', () => {
  it('has nothing to say with an active profile', () => {
    assert.equal(profileNotice('active', 8), null);
    assert.equal(profileNotice('active', 0), null);
  });

  it('offers to create the profile and says how many jobs wait', () => {
    assert.deepEqual(profileNotice('missing', 8), {
      message: 'No CV yet: 8 queued jobs wait for scoring.',
      action: 'Add your CV',
      href: PROFILE_HREF,
    });
  });

  it('offers to activate when profiles exist but none is active', () => {
    assert.deepEqual(profileNotice('inactive', 1), {
      message: 'No active profile: 1 queued job waits for scoring.',
      action: 'Set up your profile',
      href: PROFILE_HREF,
    });
  });

  it('still points to the profile when nothing is queued', () => {
    assert.deepEqual(profileNotice('missing', 0), {
      message: 'No CV yet: scoring starts once a profile is active.',
      action: 'Add your CV',
      href: PROFILE_HREF,
    });
  });

  it('covers every state', () => {
    for (const state of STATES) assert.equal(profileNotice(state, 2) === null, state === 'active');
  });
});
