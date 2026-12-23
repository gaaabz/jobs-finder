import { BELT_RADIUS, filletPolyline, nearestOnPath, type Pt3, pathMetrics } from './belt-path';
import {
  BURN_MOUTH_X,
  BURN_START_X,
  BURN_Z,
  COLLECTOR_X,
  DISMISS_EAST_X,
  DISMISS_MERGE_X,
  DISMISS_START_X,
  DISMISS_TURN_Z,
  DISMISS_Z,
  DISTRIBUTOR_X,
  DOCK_ENTRY_X,
  GOOD_BELT_Z,
  INTAKE_X,
  LOOP_X,
  type MachineSpot,
  REJECTED_BELT_Z,
  ROUTER_X,
  SOURCE_LANES,
  STORAGE_INSIDE_Z,
} from './layout';

const R = BELT_RADIUS;
/** Straight run past a bend so a branch overlaps the belt it merges into. */
const TAIL = 0.15;
/** Where the belts start: inside the intake buildings. */
const START_X = -20.4;
/** Metres of belt per chevron repeat. */
export const CHEVRON_PITCH = 0.7;

export interface BeltPiece {
  id: string;
  /** Centre line, corners already rounded. */
  path: Pt3[];
  cum: number[];
  len: number;
  /** Belt width factor (1 is the full conveyor). */
  width: number;
  /** Arc length where this piece's chevron texture starts, in metres. */
  u0: number;
  capStart: boolean;
  capEnd: boolean;
}

interface Options {
  width?: number;
  u0?: number;
  capStart?: boolean;
  capEnd?: boolean;
}

function piece(id: string, corners: [number, number][], o: Options = {}): BeltPiece {
  const path = filletPolyline(corners.map(([x, z]) => [x, 0, z] as const));
  const { cum, len } = pathMetrics(path);
  return {
    id,
    path,
    cum,
    len,
    width: o.width ?? 1,
    u0: o.u0 ?? 0,
    capStart: o.capStart ?? false,
    capEnd: o.capEnd ?? false,
  };
}

/** Chevron phase of `of` at the point nearest (x, z), so a continuing piece lines up. */
function phaseAt(of: BeltPiece, x: number, z: number): number {
  return of.u0 + nearestOnPath(of.path, of.cum, x, z).s;
}

/**
 * Every conveyor as a set of centre-line pieces: intake lanes merging into the trunk, the
 * trunk (or the distributor, machine lanes and collector), then the router's good and
 * rejected diversions. Packages round their corners with the same radius, so they travel
 * the lines drawn here.
 */
export function beltPieces(spots: readonly MachineSpot[]): BeltPiece[] {
  const out: BeltPiece[] = [];
  const multi = spots.length > 1;
  const trunkEnd = (multi ? DISTRIBUTOR_X : ROUTER_X) - R;

  const trunk = piece('trunk', [
    [START_X, 0],
    [trunkEnd, 0],
  ]);
  out.push(trunk);

  for (const lane of SOURCE_LANES) {
    if (lane.z === 0) continue;
    const mergeX = lane.mergeX ?? INTAKE_X;
    const endX = mergeX + R + TAIL;
    const shape = piece(`intake-${lane.source}`, [
      [START_X, lane.z],
      [mergeX, lane.z],
      [mergeX, 0],
      [endX, 0],
    ]);
    out.push({ ...shape, u0: endX - START_X - shape.len });
  }

  let routerFeed = trunk;
  if (multi) {
    const zs = spots.map((s) => s.z);
    const extremes = [Math.max(...zs), Math.min(...zs)].filter((z) => z !== 0);
    const u0 = trunk.len;
    const spineIn = new Map<number, BeltPiece>();
    for (const z of extremes) {
      const end = z - Math.sign(z) * R;
      const spine = piece(
        `in-${z > 0 ? 'north' : 'south'}`,
        [
          [DISTRIBUTOR_X - R, 0],
          [DISTRIBUTOR_X, 0],
          [DISTRIBUTOR_X, end],
        ],
        { u0 },
      );
      spineIn.set(Math.sign(z), spine);
      out.push(spine);
    }

    for (const [i, s] of spots.entries()) {
      const width = s.lane?.width ?? 1;
      if (s.z === 0) {
        out.push(
          piece(
            `lane-${i}`,
            [
              [DISTRIBUTOR_X - R, 0],
              [COLLECTOR_X + R, 0],
            ],
            { width, u0 },
          ),
        );
        continue;
      }
      const startZ = s.z - Math.sign(s.z) * R;
      const spine = spineIn.get(Math.sign(s.z));
      out.push(
        piece(
          `lane-${i}`,
          [
            [DISTRIBUTOR_X, startZ],
            [DISTRIBUTOR_X, s.z],
            [COLLECTOR_X, s.z],
            [COLLECTOR_X, startZ],
          ],
          { width, u0: spine ? phaseAt(spine, DISTRIBUTOR_X, startZ) : u0 },
        ),
      );
    }

    let feedU0 = u0 + R * 4;
    for (const z of extremes) {
      const end = z - Math.sign(z) * R;
      const lane = out.find((p) => p.id.startsWith('lane-') && p.path[0]?.[2] === end);
      const spine = piece(
        `out-${z > 0 ? 'north' : 'south'}`,
        [
          [COLLECTOR_X, end],
          [COLLECTOR_X, 0],
          [COLLECTOR_X + R, 0],
        ],
        { u0: lane ? lane.u0 + lane.len : u0 },
      );
      out.push(spine);
      if (z === extremes[0]) feedU0 = spine.u0 + spine.len;
    }

    routerFeed = piece(
      'feed',
      [
        [COLLECTOR_X + R, 0],
        [ROUTER_X - R, 0],
      ],
      { u0: feedU0 },
    );
    out.push(routerFeed);
  }

  const routerU = routerFeed.u0 + routerFeed.len;
  const dockEnd = DOCK_ENTRY_X + 0.75;
  const good = piece(
    'good',
    [
      [ROUTER_X - R, 0],
      [ROUTER_X, 0],
      [ROUTER_X, GOOD_BELT_Z],
      [dockEnd, GOOD_BELT_Z],
    ],
    { u0: routerU, capEnd: true },
  );
  const storageEnd = ROUTER_X + R + TAIL;
  const storage = piece(
    'storage',
    [
      [ROUTER_X, STORAGE_INSIDE_Z],
      [ROUTER_X, GOOD_BELT_Z],
      [storageEnd, GOOD_BELT_Z],
    ],
    { capStart: true },
  );
  out.push(
    good,
    { ...storage, u0: phaseAt(good, storageEnd, GOOD_BELT_Z) - storage.len },
    piece(
      'rejected',
      [
        [ROUTER_X - R, 0],
        [ROUTER_X, 0],
        [ROUTER_X, REJECTED_BELT_Z],
        [LOOP_X, REJECTED_BELT_Z],
        [LOOP_X, GOOD_BELT_Z],
        [LOOP_X + R + TAIL, GOOD_BELT_Z],
      ],
      { u0: routerU },
    ),
  );
  const burn = piece(
    'burn',
    [
      [BURN_START_X, BURN_Z],
      [BURN_MOUTH_X + 0.2, BURN_Z],
    ],
    { capStart: true, capEnd: true },
  );
  out.push(burn);

  const mergeX = DISMISS_MERGE_X + R + TAIL;
  const dismiss = piece(
    'dismiss',
    [
      [DISMISS_START_X, DISMISS_Z],
      [DISMISS_EAST_X, DISMISS_Z],
      [DISMISS_EAST_X, DISMISS_TURN_Z],
      [DISMISS_MERGE_X, DISMISS_TURN_Z],
      [DISMISS_MERGE_X, BURN_Z],
      [mergeX, BURN_Z],
    ],
    { capStart: true },
  );
  out.push({ ...dismiss, u0: phaseAt(burn, mergeX, BURN_Z) - dismiss.len });
  return out;
}
