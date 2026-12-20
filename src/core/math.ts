import type { Vec2 } from './types';

export const PI = 3.141592653589793;
export const TAU = 6.283185307179586;

/**
 * Deterministic sin/cos using only +, -, *, / so Node, Chromium, macOS, and Linux
 * agree bit-for-bit: reduce by 8, evaluate Taylor polynomial, then double angle 3 times.
 */
export function sincos(angle: number): [number, number] {
  const a = angle - TAU * Math.round(angle / TAU);
  const x = a / 8;
  const q = x * x;
  let s = x * (1 - (q / 6) * (1 - (q / 20) * (1 - q / 42)));
  let c = 1 - (q / 2) * (1 - (q / 12) * (1 - (q / 30) * (1 - q / 56)));
  for (let i = 0; i < 3; i++) {
    const nextS = 2 * s * c;
    c = 1 - 2 * s * s;
    s = nextS;
  }
  return [s, c];
}

/** Deterministic arcsin via Newton steps on our own sincos. */
export function arcsin(value: number): number {
  const x = clamp(value, -0.999999, 0.999999);
  let a = x;
  for (let i = 0; i < 6; i++) {
    const [s, c] = sincos(a);
    a -= (s - x) / c;
  }
  return a;
}

/** Deterministic integer power using repeated multiplication. */
export function powInt(base: number, exp: number): number {
  if (exp === 0) return 1;
  const neg = exp < 0;
  let n = neg ? -exp : exp;
  let acc = 1;
  let factor = base;
  while (n > 0) {
    if (n & 1) acc *= factor;
    factor *= factor;
    n >>= 1;
  }
  return neg ? 1 / acc : acc;
}

export function hypot2(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

export function clamp(value: number, min = 0, max = 1): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Pure integer hash PRNG in [0, 1); avoids libm drift across platforms. */
export function seededRandom(index: number, seed = 0): number {
  let x =
    Math.imul(Math.round(index * 16) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(seed + 11, 0xc2b2ae35);
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d);
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39);
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}

export function polygonArea(points: readonly Vec2[]): number {
  let doubled = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    doubled += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(doubled) / 2;
}

export function polygonMass(points: readonly Vec2[]): {
  area: number;
  centroid: Vec2;
  inertia: number;
} {
  let signedArea = 0;
  let cx = 0;
  let cy = 0;
  let inertia = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    const cross = p[0] * q[1] - q[0] * p[1];
    signedArea += cross / 2;
    cx += ((p[0] + q[0]) * cross) / 6;
    cy += ((p[1] + q[1]) * cross) / 6;
    inertia +=
      (cross *
        (p[0] * p[0] + p[0] * q[0] + q[0] * q[0] + p[1] * p[1] + p[1] * q[1] + q[1] * q[1])) /
      12;
  }
  const absArea = Math.abs(signedArea);
  if (absArea < 1e-9) {
    return { area: 0, centroid: [0, 0], inertia: 0 };
  }
  const centroid: Vec2 = [cx / signedArea, cy / signedArea];
  const centeredInertia =
    Math.abs(inertia) - absArea * (centroid[0] * centroid[0] + centroid[1] * centroid[1]);
  return { area: absArea, centroid, inertia: Math.max(1e-6, centeredInertia) };
}

/** Convex hull in clockwise screen order (y down) via Andrew's monotone chain. */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  if (points.length <= 2) return points.map((p): Vec2 => [p[0], p[1]]);
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const buildHalf = (list: Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const p of list) {
      while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 1e-9) {
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };

  const lower = buildHalf(sorted);
  const upper = buildHalf(sorted.reverse());
  return [...lower, ...upper];
}
