import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FactoryEvent } from './types';
import { eventsForUser } from './user-events';

const event = (id: string, userId: string | null) =>
  ({
    id,
    createdAt: '2026-10-07T00:00:00.000Z',
    runId: null,
    jobId: null,
    userId,
    postingKey: 'k',
    type: 'DETAIL_FETCHING',
    payload: null,
  }) satisfies FactoryEvent;

describe('eventsForUser', () => {
  it('keeps only the events written for the user', () => {
    const events = [event('1', 'a'), event('2', 'b'), event('3', null)];
    assert.deepEqual(
      eventsForUser(events, 'b').map((e) => e.id),
      ['2'],
    );
  });

  it('delivers nothing from other users', () => {
    assert.deepEqual(eventsForUser([event('1', 'a')], 'b'), []);
  });
});
