import { PI, convexHull, hypot2, sincos } from './math';
import type { Vec2 } from './types';

export interface AlphaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array | readonly number[];
}

export interface OutlineOptions {
  tolerance?: number;
  maxPoints?: number;
  alphaThreshold?: number;
}

export interface CircleDetectOptions {
  tolerance?: number;
  alphaThreshold?: number;
}

export function rect(width: number, height: number): Vec2[] {
  const hw = width / 2;
  const hh = height / 2;
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ];
}

export function ellipse(rx: number, ry: number, segments = 12): Vec2[] {
  const count = Math.max(3, Math.round(segments));
  const out: Vec2[] = [];
  for (let i = 0; i < count; i++) {
    const [s, c] = sincos(((i + 0.5) / count) * 2 * PI);
    out.push([c * rx, s * ry]);
  }
  return out;
}

function pointToSegmentDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return hypot2(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return hypot2(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

function isOpaque(image: AlphaImage, x: number, y: number, threshold: number): boolean {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return false;
  return image.data[(y * image.width + x) * 4 + 3] >= threshold;
}

function extractBoundary(
  image: AlphaImage,
  threshold: number,
): {
  boundary: Vec2[];
  count: number;
  sumX: number;
  sumY: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  const { width, height } = image;
  const cx = width / 2;
  const cy = height / 2;
  const boundary: Vec2[] = [];
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isOpaque(image, x, y, threshold)) continue;
      count++;
      const px = x + 0.5 - cx;
      const py = y + 0.5 - cy;
      sumX += px;
      sumY += py;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (
        !isOpaque(image, x - 1, y, threshold) ||
        !isOpaque(image, x + 1, y, threshold) ||
        !isOpaque(image, x, y - 1, threshold) ||
        !isOpaque(image, x, y + 1, threshold)
      ) {
        boundary.push([px, py]);
      }
    }
  }
  return { boundary, count, sumX, sumY, minX, maxX, minY, maxY };
}

/**
 * Extracts a simplified convex hull of the opaque pixels, relative to image centre.
 * Removing vertices from a convex hull preserves convexity at every step.
 */
export function outlineFromAlpha(image: AlphaImage, options: OutlineOptions = {}): Vec2[] {
  const tolerance = options.tolerance ?? 1.5;
  const maxPoints = Math.max(3, options.maxPoints ?? 16);
  const threshold = options.alphaThreshold ?? 16;

  const { boundary } = extractBoundary(image, threshold);
  if (boundary.length < 3) return [];

  const hull = convexHull(boundary);
  if (hull.length <= 3) return hull;

  const pts = [...hull];
  while (pts.length > 3) {
    let bestIndex = 0;
    let bestDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i + pts.length - 1) % pts.length];
      const curr = pts[i];
      const next = pts[(i + 1) % pts.length];
      const d = pointToSegmentDist(curr, prev, next);
      if (d < bestDist) {
        bestDist = d;
        bestIndex = i;
      }
    }
    if (bestDist > tolerance && pts.length <= maxPoints) break;
    pts.splice(bestIndex, 1);
  }
  return pts;
}

/**
 * Returns the radius in pixels if the opaque region is circular, otherwise undefined.
 * Combines radial uniformity of the boundary with area-to-radius consistency so squares,
 * rectangles, and rings are reliably rejected.
 */
export function circleFromAlpha(
  image: AlphaImage,
  options: CircleDetectOptions = {},
): number | undefined {
  const tolerance = options.tolerance ?? 0.06;
  const threshold = options.alphaThreshold ?? 16;
  const { boundary, count, sumX, sumY, minX, maxX, minY, maxY } = extractBoundary(image, threshold);
  if (count < 9 || boundary.length < 8) return undefined;

  const spanX = maxX - minX + 1;
  const spanY = maxY - minY + 1;
  const aspect = spanX / spanY;
  if (aspect > 1.15 || aspect < 1 / 1.15) return undefined;

  const cx = sumX / count;
  const cy = sumY / count;
  let sumR = 0;
  const radii: number[] = new Array(boundary.length);
  for (let i = 0; i < boundary.length; i++) {
    const r = hypot2(boundary[i][0] - cx, boundary[i][1] - cy);
    radii[i] = r;
    sumR += r;
  }
  const meanR = sumR / boundary.length;
  const areaRadius = Math.sqrt(count / PI);
  if (areaRadius < 2) return undefined;

  let sqErr = 0;
  let maxDev = 0;
  for (let i = 0; i < radii.length; i++) {
    const dev = Math.abs(radii[i] - meanR);
    sqErr += dev * dev;
    if (dev > maxDev) maxDev = dev;
  }
  const rms = Math.sqrt(sqErr / radii.length);
  if (rms / areaRadius > tolerance) return undefined;
  if (maxDev / areaRadius > tolerance * 2.5 + 1.5 / areaRadius) return undefined;
  if (Math.abs(areaRadius - (meanR + 0.5)) / areaRadius > tolerance * 1.5 + 1 / areaRadius) {
    return undefined;
  }

  return areaRadius;
}
