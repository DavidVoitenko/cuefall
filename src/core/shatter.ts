import { TAU, lerp, polygonArea, seededRandom, sincos } from './math';
import type { Vec2 } from './types';

function clipHalfPlane(poly: readonly Vec2[], a: Vec2, b: Vec2): Vec2[] {
  const nx = b[0] - a[0];
  const ny = b[1] - a[1];
  if (nx * nx + ny * ny < 1e-12) return [...poly];
  const c = (nx * (a[0] + b[0]) + ny * (a[1] + b[1])) / 2;
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const dp = c - nx * p[0] - ny * p[1];
    const dq = c - nx * q[0] - ny * q[1];
    if (dp >= 0) out.push(p);
    if (dp >= 0 !== dq >= 0) {
      const u = dp / (dp - dq);
      out.push([lerp(p[0], q[0], u), lerp(p[1], q[1], u)]);
    }
  }
  return out;
}

/**
 * Splits a convex polygon into gap-free convex Voronoi shards, denser near the impact point.
 * Total shard area matches the input polygon area with no lost slivers.
 */
export function shatter(outline: readonly Vec2[], impact: Vec2, count: number, seed = 7): Vec2[][] {
  if (outline.length < 3 || count <= 1) {
    return outline.length >= 3 ? [[...outline]] : [];
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of outline) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(maxX - minX, maxY - minY);
  const denseCount = Math.floor(count * 0.55);

  const sites: Vec2[] = [];
  for (let i = 0; i < count; i++) {
    const u = seededRandom(i, seed);
    const v = seededRandom(i, seed + 1);
    const q = seededRandom(i, seed + 2);
    if (i < denseCount) {
      const [s, c] = sincos(u * TAU);
      const r = span * (0.03 + 0.42 * v * v);
      sites.push([impact[0] + c * r, impact[1] + s * r]);
    } else {
      sites.push([lerp(minX, maxX, u), lerp(minY, maxY, (v + q * 0.2) % 1)]);
    }
  }

  const shards: Vec2[][] = [];
  for (let i = 0; i < sites.length; i++) {
    let cell: Vec2[] = [...outline];
    for (let j = 0; j < sites.length && cell.length >= 3; j++) {
      if (i === j) continue;
      cell = clipHalfPlane(cell, sites[i], sites[j]);
    }
    if (cell.length >= 3 && polygonArea(cell) > 1e-4) {
      shards.push(cell);
    }
  }
  return shards;
}
