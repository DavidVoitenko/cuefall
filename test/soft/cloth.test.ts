import { describe, expect, it } from 'vitest';
import { drawCloth, simulateCloth, type Vec2 } from '../../src/soft/cloth';

const BOX_OUTLINE: Vec2[] = [
  [760, 580],
  [1160, 580],
  [1160, 900],
  [760, 900],
];

function isStrictlyInsideBox(x: number, y: number, z: number, halfDepth: number): boolean {
  return x > 760.5 && x < 1159.5 && y > 580.5 && y < 899.5 && Math.abs(z) < halfDepth - 0.5;
}

function createClothMockContext() {
  let lastImage: ImageData | null = null;
  const ctx = {
    canvas: { width: 1920, height: 1080 },
    filter: 'none',
    fillStyle: '',
    imageSmoothingQuality: 'high',
    save() {},
    restore() {},
    beginPath() {},
    ellipse() {},
    fill() {},
    drawImage() {},
    createImageData(width: number, height: number): ImageData {
      return { width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: 'srgb' };
    },
    putImageData(image: ImageData) {
      lastImage = image;
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, getImage: () => lastImage };
}

describe('simulateCloth', () => {
  it('never penetrates the object or falls below the floor (pre-draped and dropped)', () => {
    const thickness = 160;
    const halfDepth = thickness / 2;
    const floor = 900;

    for (const dropAt of [undefined, 4]) {
      const cloth = simulateCloth({
        outline: BOX_OUTLINE,
        thickness,
        floor,
        width: 760,
        depth: 560,
        dropAt,
        duration: 45,
        columns: 24,
        rows: 20,
      });

      for (let f = 0; f <= 45; f++) {
        const pts = cloth.at(f);
        for (let k = 0; k < pts.length; k += 3) {
          const x = pts[k];
          const y = pts[k + 1];
          const z = pts[k + 2];
          expect(y).toBeLessThanOrEqual(floor + 1e-3);
          expect(isStrictlyInsideBox(x, y, z, halfDepth)).toBe(false);
        }
      }
    }
  });

  it('starts the yank on the exact requested frame', () => {
    const yankFrame = 18;
    const baseOpts = {
      outline: BOX_OUTLINE,
      thickness: 140,
      floor: 900,
      width: 700,
      depth: 500,
      duration: 36,
      columns: 20,
      rows: 16,
    };

    const calm = simulateCloth(baseOpts);
    const yanked = simulateCloth({
      ...baseOpts,
      yank: { frame: yankFrame, x: 3.4, y: -1.8 },
    });

    for (let f = 0; f <= yankFrame; f++) {
      expect(Array.from(yanked.at(f))).toEqual(Array.from(calm.at(f)));
    }

    const beforeMeanX = meanAxis(yanked.at(yankFrame), 0);
    const nextPts = yanked.at(yankFrame + 1);
    const calmNextPts = calm.at(yankFrame + 1);
    let maxDiff = 0;
    for (let k = 0; k < nextPts.length; k++) {
      maxDiff = Math.max(maxDiff, Math.abs(nextPts[k] - calmNextPts[k]));
    }
    expect(maxDiff).toBeGreaterThan(0.5);
    expect(meanAxis(yanked.at(32), 0)).toBeGreaterThan(beforeMeanX + 80);
  });

  it('collapses onto the floor after vanishAt without going under the floor', () => {
    const cloth = simulateCloth({
      outline: BOX_OUTLINE,
      thickness: 140,
      floor: 900,
      width: 700,
      depth: 500,
      vanishAt: 10,
      duration: 50,
      columns: 20,
      rows: 16,
    });

    const before = meanAxis(cloth.at(10), 1);
    const after = meanAxis(cloth.at(48), 1);
    expect(after).toBeGreaterThan(before + 100);

    const endPts = cloth.at(50);
    for (let k = 0; k < endPts.length; k += 3) {
      expect(endPts[k + 1]).toBeLessThanOrEqual(900 + 1e-3);
    }
  });

  it('produces identical results across separate runs and arbitrary frame order', () => {
    const opts = {
      outline: BOX_OUTLINE,
      thickness: 140,
      floor: 900,
      width: 680,
      depth: 480,
      dropAt: 3,
      yank: { frame: 20, x: -2.8, y: -1.4 },
      duration: 30,
      columns: 18,
      rows: 14,
    };

    const runA = simulateCloth(opts);
    const runB = simulateCloth(opts);

    expect(Array.from(runA.at(25))).toEqual(Array.from(runB.at(25)));
    expect(Array.from(runA.at(10))).toEqual(Array.from(runB.at(10)));
    expect(Array.from(runA.at(25))).toEqual(Array.from(runB.at(25)));
  });

  it('renders opaque satin-shaded pixels with fold luminance variation', () => {
    const cloth = simulateCloth({
      outline: BOX_OUTLINE,
      thickness: 140,
      floor: 900,
      width: 640,
      depth: 440,
      duration: 10,
      columns: 22,
      rows: 18,
    });

    const { ctx, getImage } = createClothMockContext();
    drawCloth(ctx, cloth, 5, { color: '#a3122a', light: [-0.4, -0.7, 0.6] });

    const img = getImage();
    expect(img).not.toBeNull();
    let opaquePixels = 0;
    let minLum = 255;
    let maxLum = 0;
    for (let i = 0; i < img!.data.length; i += 4) {
      const a = img!.data[i + 3];
      if (a === 0) continue;
      expect(a).toBe(255);
      opaquePixels++;
      const lum = img!.data[i] * 0.3 + img!.data[i + 1] * 0.59 + img!.data[i + 2] * 0.11;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }
    expect(opaquePixels).toBeGreaterThan(5000);
    expect(maxLum - minLum).toBeGreaterThan(45);
  });
});

function meanAxis(pts: Float32Array, offset: 0 | 1 | 2): number {
  let sum = 0;
  let count = 0;
  for (let k = offset; k < pts.length; k += 3) {
    sum += pts[k];
    count++;
  }
  return sum / count;
}
