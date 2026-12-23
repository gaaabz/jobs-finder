import type { SourceName } from '@jobs-finder/database';

export type FactoryStation =
  | 'incoming'
  | 'queue'
  | 'analysis'
  | 'scoring'
  | 'router'
  | 'good'
  | 'rejected'
  | 'applications'
  | 'incinerator';

/** How far the router and everything after it sit east of the original floor plan. */
export const EAST = 4.7;

/** [targetX, targetY, targetZ, cameraRadius] */
export const STATION_FOCUS: Record<FactoryStation, [number, number, number, number]> = {
  incoming: [-15.5, 0, 0, 29],
  queue: [-1.9, 0, 0, 15],
  analysis: [-6, 0, 0, 17],
  scoring: [4.7, 0, 0, 17],
  router: [6 + EAST, 0, 0, 19],
  good: [10.6 + EAST, 0, -6.2, 25],
  rejected: [12.3 + EAST, 0, 6.3, 22],
  applications: [21.6 + EAST, 0, -5.6, 21],
  incinerator: [21.5, 0, 9.5, 20],
};

export const SPEED = 2.4;
export const PK_Y = 0.71;
export const LIFT_Y = 2.3;
export const BELT_Z = 0;

export const ANALYSIS_X = -6;
export const WAIT_X = -3.2;
export const PRE_SCORING_X = -0.9;
/** Perpendicular belts that feed the scoring lanes and gather them again. */
export const DISTRIBUTOR_X = 1.2;
export const COLLECTOR_X = 8.2;
export const SCORING_X = (DISTRIBUTOR_X + COLLECTOR_X) / 2;
export const ROUTER_X = 6 + EAST;
/** A point on the router feed belt, clear of the collector. */
export const ROUTER_INLET_X = ROUTER_X - 1.3;

type Pt3 = [number, number, number];

export interface MachineSpot {
  x: number;
  z: number;
  scale: number;
  /** Belt points from the pre-scoring stop to the machine, and from it to the router feed. */
  entry: Pt3[];
  exit: Pt3[];
  /** Belt width factor of the lane; null when the machine sits on the main belt. */
  lane: { width: number } | null;
}

const LANE_SCALE = [0.85, 0.8, 0.75, 0.7, 0.65, 0.62, 0.6];

/**
 * One machine keeps the original spot on the straight main belt. More end the main belt in
 * a distributor that feeds one straight lane per machine at 90°, and a collector gathers
 * the lanes into the router feed. Machines alternate along their lanes so none hides the
 * one behind it from the default camera.
 */
export function scoringLayout(count: number): MachineSpot[] {
  const n = clamp(Math.round(count), 1, 8);
  if (n === 1)
    return [{ x: SCORING_X, z: 0, scale: 1, entry: [[SCORING_X, PK_Y, 0]], exit: [], lane: null }];
  const scale = LANE_SCALE[n - 2] ?? 0.6;
  const pitch = Math.max(4 * scale, 2.3);
  // Narrow the lane just enough for its frame to clear the machine posts.
  const width = Math.min(1, (0.98 * scale - 0.05) / 0.78);
  return Array.from({ length: n }, (_, i) => {
    const z = (i - (n - 1) / 2) * pitch;
    const x = SCORING_X + (i % 2 ? 1 : -1);
    return {
      x,
      z,
      scale,
      entry: [
        [DISTRIBUTOR_X, PK_Y, 0],
        [DISTRIBUTOR_X, PK_Y, z],
        [x, PK_Y, z],
      ],
      exit: [
        [COLLECTOR_X, PK_Y, z],
        [COLLECTOR_X, PK_Y, 0],
      ],
      lane: { width },
    };
  });
}

/** Camera focus for the whole scoring group. */
export function scoringFocus(count: number): [number, number, number, number] {
  const n = clamp(Math.round(count), 1, 8);
  return [SCORING_X, 0, 0, n === 1 ? 17 : n <= 3 ? 21 : n <= 5 ? 25 : 29];
}
export const GOOD_BELT_Z = -5.75;
export const REJECTED_BELT_Z = 5.75;
export const STORAGE_DOOR_Z = -7.5;
export const STORAGE_INSIDE_Z = -8.4;
export const LOOP_X = 16.6 + EAST;
export const DOCK_ENTRY_X = 19.4 + EAST;
export const INTAKE_X = -15;

/** The incinerator belt: along the south side of the Rejected bins into the furnace mouth. */
export const BURN_Z = 10.3;
export const BURN_START_X = 14.2;
export const BURN_MOUTH_X = 23.9;

/**
 * Dismissed jobs leave the Good Jobs racks over their north side, ride east past the
 * Applications pad, come back along the south and merge into the burn belt.
 */
export const DISMISS_Z = -10.6;
export const DISMISS_START_X = 14;
export const DISMISS_EAST_X = 29.9;
export const DISMISS_TURN_Z = 6.6;
export const DISMISS_MERGE_X = 22.6;
/** Height packages clear the racks at on their way out. */
export const RACK_CLEAR_Y = 2.7;

/** Intake tunnels, one per source the pipeline actually has. */
export const SOURCE_LANES: {
  source: SourceName;
  label: string;
  z: number;
  color: number;
  /** Image for the building sign; null draws the generic briefcase sign with `mark`. */
  logo: string | null;
  /** Text and ink of the generic sign; used when `logo` is null. */
  mark?: { text: string; ink: string };
  /** Where the lane joins the main belt; defaults to INTAKE_X. */
  mergeX?: number;
}[] = [
  { source: 'LINKEDIN', label: 'LinkedIn', z: -4.5, color: 0x60a5fa, logo: '/logos/linkedin.svg' },
  {
    source: 'SOMEWHERE',
    label: 'Somewhere',
    z: 4.5,
    color: 0x2dd4bf,
    logo: '/logos/somewhere.png',
  },
  {
    source: 'GETONBOARD',
    label: 'Get on Board',
    z: 0,
    color: 0xfb923c,
    logo: '/logos/getonboard.svg',
  },
  {
    source: 'ATS',
    label: 'ATS boards',
    z: 9,
    color: 0x818cf8,
    logo: null,
    mark: { text: 'ATS', ink: '#A5B4FC' },
    mergeX: -11.2,
  },
  {
    source: 'HOWDY',
    label: 'Howdy',
    z: -9,
    color: 0xf472b6,
    logo: null,
    mark: { text: 'Howdy', ink: '#F9A8D4' },
    mergeX: -11.2,
  },
  {
    source: 'STRIDER',
    label: 'Strider',
    z: -13.5,
    color: 0xa3e635,
    logo: null,
    mark: { text: 'Strider', ink: '#BEF264' },
    mergeX: -9.8,
  },
];

export const laneMergeX = (z: number): number =>
  SOURCE_LANES.find((l) => Math.abs(l.z - z) < 0.1)?.mergeX ?? INTAKE_X;

export const COLORS = {
  ground: 0x0b1020,
  neutral: 0x94a3b8,
  analysis: 0x38bdf8,
  scoring: 0xa78bfa,
  good: 0x34d399,
  amber: 0xf5b84b,
  rejected: 0xf87171,
  applied: 0x38bdf8,
};

export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
export const rnd = (a: number, b: number) => a + Math.random() * (b - a);
