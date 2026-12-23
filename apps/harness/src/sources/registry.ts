import { AtsSource } from './ats/index';
import { GetOnBoardSource } from './getonboard/index';
import { HowdySource } from './howdy/index';
import { LinkedInSource } from './linkedin/index';
import { SomewhereSource } from './somewhere/index';
import { StriderSource } from './strider/index';
import type { JobSource } from './types';

/**
 * Every source instance the harness actually runs, in one place.
 *
 * Pulled out of orchestrator.ts so pipeline/liveness.ts can share the exact same instances
 * for its post-run sweep instead of maintaining a second list that can drift from this one.
 * It is also the single source of truth for what the harness implements: `executeRun` derives
 * the registered-source list scope.ts's `resolveRunQueries` matches against straight from this
 * array's names, so an enabled query whose source nothing implements is surfaced as drift, and
 * a source added here is automatically visible to every consumer.
 */
export const SOURCES: JobSource[] = [
  new LinkedInSource(),
  new SomewhereSource(),
  new GetOnBoardSource(),
  new AtsSource(),
  new HowdySource(),
  new StriderSource(),
];
