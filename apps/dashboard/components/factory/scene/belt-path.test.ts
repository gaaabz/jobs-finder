import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BELT_RADIUS, filletPolyline, nearestOnPath, pathMetrics, sampleAt } from './belt-path';
import { beltPieces } from './belts';
import { laneMergeX, SOURCE_LANES, scoringLayout } from './layout';

const heading = (a: readonly number[], b: readonly number[]) =>
  Math.atan2((b[2] ?? 0) - (a[2] ?? 0), (b[0] ?? 0) - (a[0] ?? 0));

test('a right-angle corner becomes an arc that is shorter than the sharp path', () => {
  const sharp = [
    [0, 0, 0],
    [10, 0, 0],
    [10, 0, 10],
  ] as const;
  const path = filletPolyline(sharp);
  const { len } = pathMetrics(path);
  const r = BELT_RADIUS;
  assert.ok(Math.abs(len - (20 - 2 * r + (Math.PI * r) / 2)) < 0.02);
  assert.deepEqual(path[0], [0, 0, 0]);
  assert.deepEqual(path[path.length - 1], [10, 0, 10]);
});

test('heading changes gradually through a fillet', () => {
  const path = filletPolyline([
    [0, 0, 0],
    [8, 0, 0],
    [8, 0, 8],
  ]);
  for (let i = 2; i < path.length; i++) {
    const a = heading(path[i - 2] as number[], path[i - 1] as number[]);
    const b = heading(path[i - 1] as number[], path[i] as number[]);
    assert.ok(Math.abs(b - a) < Math.PI / 8, `turn ${i} is ${b - a}`);
  }
});

test('the arc stays inside the corner and sampling follows the heading', () => {
  const path = filletPolyline([
    [0, 0, 0],
    [8, 0, 0],
    [8, 0, 8],
  ]);
  const { cum, len } = pathMetrics(path);
  const mid = sampleAt(path, cum, len / 2);
  assert.ok(mid.x < 8 && mid.z > 0);
  assert.ok(mid.tx > 0 && mid.tz > 0);
  assert.equal(sampleAt(path, cum, 0).tx, 1);
  assert.equal(sampleAt(path, cum, len).tz, 1);
});

test('corners next to a vertical move or collinear points are left alone', () => {
  const lifted = filletPolyline([
    [0, 0, 0],
    [5, 0, 0],
    [5, 1, 0],
  ]);
  assert.equal(lifted.length, 3);
  const straight = filletPolyline([
    [0, 0, 0],
    [3, 0, 0],
    [6, 0, 0],
  ]);
  assert.equal(straight.length, 3);
});

test('two corners on a short leg shrink instead of overlapping', () => {
  const path = filletPolyline([
    [0, 0, 0],
    [4, 0, 0],
    [4, 0, 1],
    [8, 0, 1],
  ]);
  const { len } = pathMetrics(path);
  assert.ok(len < 4 + 1 + 4 && len > 8);
  const zs = path.map((p) => p[2]);
  assert.ok(Math.min(...zs) >= -1e-9 && Math.max(...zs) <= 1 + 1e-9);
});

test('nearestOnPath reports the arc length of the closest point', () => {
  const path = filletPolyline([
    [0, 0, 0],
    [10, 0, 0],
  ]);
  const { cum } = pathMetrics(path);
  const near = nearestOnPath(path, cum, 4, 2);
  assert.ok(Math.abs(near.s - 4) < 1e-9 && Math.abs(near.dist - 2) < 1e-9);
});

test('belt pieces exist and stay finite for every scoring concurrency', () => {
  for (let n = 1; n <= 8; n++) {
    const pieces = beltPieces(scoringLayout(n));
    assert.ok(pieces.length >= 5, `n=${n}`);
    for (const p of pieces) {
      assert.ok(p.len > 0 && Number.isFinite(p.u0), `${p.id} n=${n}`);
      for (const pt of p.path) assert.ok(pt.every(Number.isFinite), `${p.id} n=${n}`);
    }
    assert.equal(new Set(pieces.map((p) => p.id)).size, pieces.length, `n=${n}`);
  }
});

test('no intake lane runs across the horizontal run of another lane', () => {
  for (const lane of SOURCE_LANES) {
    const x = laneMergeX(lane.z);
    const [lo, hi] = [Math.min(lane.z, 0), Math.max(lane.z, 0)];
    for (const other of SOURCE_LANES) {
      if (other === lane || other.z <= lo || other.z >= hi) continue;
      assert.ok(x >= laneMergeX(other.z), `${lane.source} crosses ${other.source}`);
    }
  }
});
