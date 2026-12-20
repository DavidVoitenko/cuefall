import { describe, expect, it } from 'vitest';
import {
  circleFromAlpha,
  hypot2,
  outlineFromAlpha,
  polygonArea,
  sincos,
  type AlphaImage,
} from '../../src/core';

function renderAlpha(
  width: number,
  height: number,
  inside: (x: number, y: number) => boolean,
): AlphaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = width / 2;
  const cy = height / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (inside(x + 0.5 - cx, y + 0.5 - cy)) {
        const i = (y * width + x) * 4;
        data[i] = 255;
        data[i + 1] = 255;
        data[i + 2] = 255;
        data[i + 3] = 255;
      }
    }
  }
  return { width, height, data };
}

describe('alpha outline and circle detection', () => {
  it('detects a circle radius and extracts a convex hull around it', () => {
    const radius = 48;
    const img = renderAlpha(140, 140, (x, y) => x * x + y * y <= radius * radius);

    const detected = circleFromAlpha(img);
    expect(detected).toBeDefined();
    expect(Math.abs(detected! - radius)).toBeLessThan(1.5);

    const hull = outlineFromAlpha(img, { tolerance: 1.5, maxPoints: 16 });
    expect(hull.length).toBeGreaterThanOrEqual(8);
    expect(hull.length).toBeLessThanOrEqual(16);
    for (const [x, y] of hull) {
      expect(Math.abs(hypot2(x, y) - radius)).toBeLessThan(2.5);
    }
  });

  it('extracts four corners for a square and rejects it as a circle', () => {
    const half = 45;
    const img = renderAlpha(140, 140, (x, y) => Math.abs(x) <= half && Math.abs(y) <= half);

    expect(circleFromAlpha(img)).toBeUndefined();

    const hull = outlineFromAlpha(img, { tolerance: 1.5, maxPoints: 12 });
    expect(hull.length).toBe(4);
    const area = polygonArea(hull);
    const expected = half * 2 * (half * 2);
    expect(Math.abs(area - expected) / expected).toBeLessThan(0.05);
  });

  it('extracts rotated corners for a tilted rectangle and rejects it as a circle', () => {
    const angle = 0.52;
    const [s, c] = sincos(angle);
    const halfW = 60;
    const halfH = 28;
    const img = renderAlpha(180, 180, (x, y) => {
      const lx = x * c + y * s;
      const ly = -x * s + y * c;
      return Math.abs(lx) <= halfW && Math.abs(ly) <= halfH;
    });

    expect(circleFromAlpha(img)).toBeUndefined();

    const hull = outlineFromAlpha(img, { tolerance: 1.8, maxPoints: 12 });
    expect(hull.length).toBe(4);

    const expectedCorners: [number, number][] = [
      [-halfW, -halfH],
      [halfW, -halfH],
      [halfW, halfH],
      [-halfW, halfH],
    ].map(([lx, ly]) => [lx * c - ly * s, lx * s + ly * c]);

    for (const corner of expectedCorners) {
      const nearest = Math.min(...hull.map(([hx, hy]) => hypot2(hx - corner[0], hy - corner[1])));
      expect(nearest).toBeLessThan(3);
    }
  });
});
