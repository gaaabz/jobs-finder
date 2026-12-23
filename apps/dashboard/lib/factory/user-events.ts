import type { FactoryEvent } from './types';

/** Events carry the user they were written for; anything else never reaches this stream. */
export function eventsForUser(events: FactoryEvent[], userId: string): FactoryEvent[] {
  return events.filter((event) => event.userId === userId);
}
