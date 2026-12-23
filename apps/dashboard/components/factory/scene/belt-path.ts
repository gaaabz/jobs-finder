export type Pt3 = readonly [number, number, number];

/** Centre-line radius of a belt bend; also the radius package routes are rounded with. */
export const BELT_RADIUS = 1;

const EPS = 1e-6;
const STEPS_PER_QUARTER = 10;

interface Leg {
  dx: number;
  dz: number;
  len: number;
}

function legOf(a: Pt3, b: Pt3): Leg {
  const dx = b[0] - a[0];
  const dz = b[2] - a[2];
  return { dx, dz, len: Math.hypot(dx, dz) };
}

function dedupe(pts: readonly Pt3[]): Pt3[] {
  const out: Pt3[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (
      last &&
      Math.abs(last[0] - p[0]) < EPS &&
      Math.abs(last[1] - p[1]) < EPS &&
      Math.abs(last[2] - p[2]) < EPS
    )
      continue;
    out.push(p);
  }
  return out;
}

/**
 * Rounds every horizontal corner of a polyline with an arc of `radius`, sampled densely.
 * Corners next to a vertical move, collinear points and path ends stay as given. A corner
 * shares its legs with a neighbouring corner, so its arc shrinks to fit rather than overlap.
 */
export function filletPolyline(
  input: readonly Pt3[],
  radius = BELT_RADIUS,
): [number, number, number][] {
  const pts = dedupe(input);
  const n = pts.length;
  const legs: Leg[] = [];
  for (let i = 1; i < n; i++) legs.push(legOf(pts[i - 1] as Pt3, pts[i] as Pt3));

  const turn = (i: number): number => {
    const a = legs[i - 1];
    const b = legs[i];
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    if (!a || !b || !p0 || !p1 || !p2) return 0;
    if (Math.abs(p0[1] - p1[1]) > EPS || Math.abs(p1[1] - p2[1]) > EPS) return 0;
    const cross = (a.dx * b.dz - a.dz * b.dx) / (a.len * b.len);
    const dot = (a.dx * b.dx + a.dz * b.dz) / (a.len * b.len);
    const angle = Math.atan2(Math.abs(cross), dot);
    return angle < 0.02 || angle > Math.PI - 0.02 ? 0 : angle;
  };
  const angles = pts.map((_, i) => (i > 0 && i < n - 1 ? turn(i) : 0));

  const out: [number, number, number][] = [];
  const first = pts[0];
  if (first) out.push([first[0], first[1], first[2]]);

  for (let i = 1; i < n; i++) {
    const p = pts[i] as Pt3;
    const angle = angles[i] ?? 0;
    if (angle === 0) {
      out.push([p[0], p[1], p[2]]);
      continue;
    }
    const a = legs[i - 1] as Leg;
    const b = legs[i] as Leg;
    const share = (j: number, leg: Leg) =>
      j > 0 && j < n - 1 && angles[j] ? leg.len / 2 : leg.len;
    const room = Math.min(share(i - 1, a), share(i + 1, b));
    const tangent = Math.min(radius * Math.tan(angle / 2), room);
    const r = tangent / Math.tan(angle / 2);

    const ux = a.dx / a.len;
    const uz = a.dz / a.len;
    const vx = b.dx / b.len;
    const vz = b.dz / b.len;
    const sx = p[0] - ux * tangent;
    const sz = p[2] - uz * tangent;
    let nx = -uz;
    let nz = ux;
    if (nx * vx + nz * vz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const cx = sx + nx * r;
    const cz = sz + nz * r;
    const a0 = Math.atan2(sz - cz, sx - cx);
    const ex = p[0] + vx * tangent;
    const ez = p[2] + vz * tangent;
    let delta = Math.atan2(ez - cz, ex - cx) - a0;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta < -Math.PI) delta += 2 * Math.PI;

    const steps = Math.max(3, Math.ceil((Math.abs(delta) / (Math.PI / 2)) * STEPS_PER_QUARTER));
    out.push([sx, p[1], sz]);
    for (let k = 1; k < steps; k++) {
      const t = a0 + (delta * k) / steps;
      out.push([cx + Math.cos(t) * r, p[1], cz + Math.sin(t) * r]);
    }
    out.push([ex, p[1], ez]);
  }
  return dedupe(out) as [number, number, number][];
}

export interface PathMetrics {
  cum: number[];
  len: number;
}

export function pathMetrics(pts: readonly Pt3[]): PathMetrics {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Pt3;
    const b = pts[i] as Pt3;
    cum.push((cum[i - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  return { cum, len: cum[cum.length - 1] ?? 0 };
}

export interface PathSample {
  x: number;
  y: number;
  z: number;
  /** Unit heading in the xz plane. */
  tx: number;
  tz: number;
}

export function sampleAt(pts: readonly Pt3[], cum: readonly number[], s: number): PathSample {
  let i = 1;
  while (i < cum.length - 1 && (cum[i] ?? 0) < s) i++;
  const a = pts[i - 1];
  const b = pts[i];
  if (!a || !b) {
    const only = a ?? [0, 0, 0];
    return { x: only[0], y: only[1], z: only[2], tx: 1, tz: 0 };
  }
  const c0 = cum[i - 1] ?? 0;
  const seg = (cum[i] ?? 0) - c0 || 1;
  const k = Math.max(0, Math.min(1, (s - c0) / seg));
  const hx = b[0] - a[0];
  const hz = b[2] - a[2];
  const h = Math.hypot(hx, hz) || 1;
  return {
    x: a[0] + (b[0] - a[0]) * k,
    y: a[1] + (b[1] - a[1]) * k,
    z: a[2] + (b[2] - a[2]) * k,
    tx: hx / h,
    tz: hz / h,
  };
}

/** Closest point of a polyline to (x, z): its distance and the arc length where it lies. */
export function nearestOnPath(
  pts: readonly Pt3[],
  cum: readonly number[],
  x: number,
  z: number,
): { dist: number; s: number } {
  let best = { dist: Number.POSITIVE_INFINITY, s: 0 };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Pt3;
    const b = pts[i] as Pt3;
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    const l2 = dx * dx + dz * dz;
    const k = l2 < EPS ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / l2));
    const d = Math.hypot(a[0] + dx * k - x, a[2] + dz * k - z);
    if (d < best.dist) best = { dist: d, s: (cum[i - 1] ?? 0) + Math.sqrt(l2) * k };
  }
  return best;
}

/** Splits long legs so no step exceeds `step`; corners and ends are kept. */
export function densify(pts: readonly Pt3[], step = 0.2): [number, number, number][] {
  const out: [number, number, number][] = [];
  const first = pts[0];
  if (first) out.push([first[0], first[1], first[2]]);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Pt3;
    const b = pts[i] as Pt3;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  return out;
}
