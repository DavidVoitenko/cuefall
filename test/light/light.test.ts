import { describe, expect, it } from 'vitest';
import {
  castShadow,
  computeShadows,
  createRelight,
  filmGrainTile,
  MATERIALS,
  neighborBounceLights,
  normalsFromAlpha,
  presetLights,
  type Light,
  type LightMaterialName,
  type PixelBuffer,
  type Rgb,
  type ShadowCanvasContext,
} from '../../src/light';

function makeDisk(
  size: number,
  radius: number,
  fill: Rgb,
  transparentRgb: Rgb = [0, 0, 0],
): PixelBuffer {
  const data = new Uint8ClampedArray(size * size * 4);
  const cx = (size - 1) * 0.5;
  const cy = (size - 1) * 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= radius) {
        data[i] = fill[0];
        data[i + 1] = fill[1];
        data[i + 2] = fill[2];
        data[i + 3] = 255;
      } else {
        data[i] = transparentRgb[0];
        data[i + 1] = transparentRgb[1];
        data[i + 2] = transparentRgb[2];
        data[i + 3] = 0;
      }
    }
  }
  return { width: size, height: size, data };
}

function lumaAt(buf: PixelBuffer, x: number, y: number): number {
  const i = (y * buf.width + x) * 4;
  return 0.299 * buf.data[i] + 0.587 * buf.data[i + 1] + 0.114 * buf.data[i + 2];
}

function averageSideLuma(buf: PixelBuffer, side: 'left' | 'right'): number {
  const mid = buf.width * 0.5;
  let sum = 0;
  let count = 0;
  for (let y = 0; y < buf.height; y++) {
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      if (buf.data[i + 3] === 0) {
        continue;
      }
      if ((side === 'left' && x < mid - 2) || (side === 'right' && x > mid + 2)) {
        sum += lumaAt(buf, x, y);
        count++;
      }
    }
  }
  return count > 0 ? sum / count : 0;
}

function averageWorldSideLuma(
  buf: PixelBuffer,
  pose: { x: number; y: number; angle: number; scale: number },
  side: 'left' | 'right',
): number {
  const cx = buf.width * 0.5;
  const cy = buf.height * 0.5;
  const cos = Math.cos(pose.angle);
  const sin = Math.sin(pose.angle);
  let sum = 0;
  let count = 0;

  for (let y = 0; y < buf.height; y++) {
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      if (buf.data[i + 3] === 0) {
        continue;
      }
      const du = (x - cx) * pose.scale;
      const dv = (y - cy) * pose.scale;
      const wx = pose.x + du * cos - dv * sin;
      if ((side === 'left' && wx < pose.x - 2) || (side === 'right' && wx > pose.x + 2)) {
        sum += lumaAt(buf, x, y);
        count++;
      }
    }
  }
  return count > 0 ? sum / count : 0;
}

describe('normalsFromAlpha', () => {
  it('builds a spherical normal field from a circular alpha cutout', () => {
    const disk = makeDisk(64, 24, [150, 150, 150]);
    const normals = normalsFromAlpha(disk, { roundness: 1, detail: 0 });

    expect(normals.width).toBe(64);
    expect(normals.height).toBe(64);

    const leftIdx = (32 * 64 + 14) * 4;
    const rightIdx = (32 * 64 + 49) * 4;
    const topIdx = (14 * 64 + 32) * 4;
    const bottomIdx = (49 * 64 + 32) * 4;
    const centerIdx = (32 * 64 + 32) * 4;

    expect(normals.data[leftIdx]).toBeLessThan(100);
    expect(normals.data[rightIdx]).toBeGreaterThan(155);
    expect(normals.data[topIdx + 1]).toBeLessThan(100);
    expect(normals.data[bottomIdx + 1]).toBeGreaterThan(155);
    expect(normals.data[centerIdx + 2]).toBeGreaterThan(245);
    expect(normals.data[3]).toBe(0);
  });

  it('produces flat normals when roundness and detail are zero', () => {
    const disk = makeDisk(32, 12, [140, 140, 140]);
    const normals = normalsFromAlpha(disk, { roundness: 0, detail: 0 });
    const center = (16 * 32 + 16) * 4;
    expect([normals.data[center], normals.data[center + 1], normals.data[center + 2]]).toEqual([
      128, 128, 255,
    ]);
  });

  it('encodes luminance micro-relief when detail is positive', () => {
    const disk = makeDisk(32, 12, [100, 100, 100]);
    for (let y = 10; y < 22; y++) {
      for (let x = 16; x < 24; x++) {
        const i = (y * 32 + x) * 4;
        if (disk.data[i + 3] > 0) {
          disk.data[i] = 220;
          disk.data[i + 1] = 220;
          disk.data[i + 2] = 220;
        }
      }
    }
    const normals = normalsFromAlpha(disk, { roundness: 0, detail: 0.8 });
    const seam = (16 * 32 + 16) * 4;
    expect(normals.data[seam]).toBeLessThan(110);
  });
});

describe('createRelight', () => {
  const leftLight: Light = {
    x: 40,
    y: 200,
    height: 90,
    color: [255, 255, 255],
    power: 1.2,
    radius: 500,
  };

  it('brightens the left side of a sphere more than the right when lit from the left', () => {
    const sphere = makeDisk(64, 24, [130, 130, 130]);
    const relight = createRelight({
      image: sphere,
      material: 'plastic',
      normalOptions: { roundness: 1, detail: 0 },
    });

    const out = relight.render({
      lights: [leftLight],
      pose: { x: 200, y: 200, angle: 0, scale: 1 },
    });

    const leftLuma = averageSideLuma(out, 'left');
    const rightLuma = averageSideLuma(out, 'right');

    expect(leftLuma).toBeGreaterThan(130);
    expect(rightLuma).toBeLessThan(130);
    expect(leftLuma - rightLuma).toBeGreaterThan(35);
  });

  it('keeps the lit side facing the lamp when the object rotates 180 degrees', () => {
    const sphere = makeDisk(64, 24, [130, 130, 130]);
    const relight = createRelight({
      image: sphere,
      material: 'plastic',
      normalOptions: { roundness: 1, detail: 0 },
    });

    const uprightPose = { x: 200, y: 200, angle: 0, scale: 1 };
    const flippedPose = { x: 200, y: 200, angle: Math.PI, scale: 1 };

    const upright = relight.render({ lights: [leftLight], pose: uprightPose });
    const flipped = relight.render({ lights: [leftLight], pose: flippedPose });

    // In sprite-local coordinates, rotating 180 deg flips which texture side faces the fixed left lamp.
    expect(averageSideLuma(upright, 'left')).toBeGreaterThan(averageSideLuma(upright, 'right'));
    expect(averageSideLuma(flipped, 'right')).toBeGreaterThan(averageSideLuma(flipped, 'left'));

    // Mapped back into frame coordinates, the world-left side facing the lamp stays brighter in both poses.
    expect(averageWorldSideLuma(upright, uprightPose, 'left')).toBeGreaterThan(
      averageWorldSideLuma(upright, uprightPose, 'right'),
    );
    expect(averageWorldSideLuma(flipped, flippedPose, 'left')).toBeGreaterThan(
      averageWorldSideLuma(flipped, flippedPose, 'right'),
    );
  });

  it('leaves transparent pixels completely unchanged', () => {
    const hiddenRgb: Rgb = [17, 42, 99];
    const sphere = makeDisk(48, 16, [150, 140, 130], hiddenRgb);
    const relight = createRelight({ image: sphere, material: 'metal' });

    const out = relight.render({
      lights: [leftLight],
      pose: { x: 200, y: 200, angle: 0.4, scale: 1 },
      floor: { grounding: true, bounce: [255, 220, 180] },
      sheen: 0.5,
    });

    for (let i = 0; i < sphere.data.length; i += 4) {
      if (sphere.data[i + 3] === 0) {
        expect(out.data[i]).toBe(hiddenRgb[0]);
        expect(out.data[i + 1]).toBe(hiddenRgb[1]);
        expect(out.data[i + 2]).toBe(hiddenRgb[2]);
        expect(out.data[i + 3]).toBe(0);
      }
    }
  });

  it('returns the original image unchanged when light power is zero', () => {
    const sphere = makeDisk(48, 18, [120, 145, 175]);
    const relight = createRelight({ image: sphere, material: 'stone' });

    const zeroPower: Light = { ...leftLight, power: 0 };
    const out = relight.render({
      lights: [zeroPower],
      pose: { x: 200, y: 200, angle: 0.7, scale: 1 },
    });

    expect(out.width).toBe(sphere.width);
    expect(out.height).toBe(sphere.height);
    expect(Array.from(out.data)).toEqual(Array.from(sphere.data));
  });

  it('gives gold a warm highlight under neutral white light', () => {
    const neutralSphere = makeDisk(64, 24, [135, 135, 135]);
    const goldRelight = createRelight({
      image: neutralSphere,
      material: 'gold',
      normalOptions: { roundness: 1, detail: 0 },
    });
    const plasticRelight = createRelight({
      image: neutralSphere,
      material: 'plastic',
      normalOptions: { roundness: 1, detail: 0 },
    });

    const frontKey: Light = {
      x: 175,
      y: 180,
      height: 120,
      color: [255, 255, 255],
      power: 1.5,
      radius: 500,
    };
    const pose = { x: 200, y: 200, angle: 0, scale: 1 };

    const goldOut = goldRelight.render({ lights: [frontKey], pose });
    const plasticOut = plasticRelight.render({ lights: [frontKey], pose });

    // Locate the brightest specular pixel on the gold sphere.
    let peakIdx = 0;
    let peakLuma = -1;
    for (let i = 0; i < goldOut.data.length; i += 4) {
      if (goldOut.data[i + 3] === 0) {
        continue;
      }
      const l = goldOut.data[i] + goldOut.data[i + 1] + goldOut.data[i + 2];
      if (l > peakLuma) {
        peakLuma = l;
        peakIdx = i;
      }
    }

    const r = goldOut.data[peakIdx];
    const g = goldOut.data[peakIdx + 1];
    const b = goldOut.data[peakIdx + 2];
    const goldWarmth = r - b;
    const plasticWarmth = plasticOut.data[peakIdx] - plasticOut.data[peakIdx + 2];

    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    expect(goldWarmth).toBeGreaterThan(15);
    expect(goldWarmth).toBeGreaterThan(plasticWarmth + 10);
  });

  it('supports all nine materials deterministically regardless of render order', () => {
    const names = Object.keys(MATERIALS) as LightMaterialName[];
    expect(names.sort()).toEqual([
      'fabric',
      'glass',
      'gold',
      'leather',
      'metal',
      'paper',
      'plastic',
      'stone',
      'wood',
    ]);

    const sphere = makeDisk(32, 12, [140, 120, 100]);
    const relight = createRelight({ image: sphere, material: 'wood' });
    const first = relight.render({
      lights: [leftLight],
      pose: { x: 200, y: 200, angle: 0, scale: 1 },
    });
    relight.render({ lights: [leftLight], pose: { x: 500, y: 100, angle: 1.2, scale: 2 } });
    const repeat = relight.render({
      lights: [leftLight],
      pose: { x: 200, y: 200, angle: 0, scale: 1 },
    });

    expect(Array.from(repeat.data)).toEqual(Array.from(first.data));
  });
});

describe('castShadow and lighting helpers', () => {
  it('casts directional floor shadows opposite the light and fades contact with elevation', () => {
    const leftLamp: Light = {
      x: 200,
      y: 120,
      height: 300,
      color: [255, 230, 190],
      power: 1.2,
      radius: 1200,
    };
    const rightLamp: Light = { ...leftLamp, x: 1400 };

    const groundedLeft = computeShadows({
      x: 800,
      floorY: 900,
      width: 140,
      height: 220,
      lights: [leftLamp],
    });
    const groundedRight = computeShadows({
      x: 800,
      floorY: 900,
      width: 140,
      height: 220,
      lights: [rightLamp],
    });
    const lifted = computeShadows({
      x: 800,
      floorY: 900,
      width: 140,
      height: 220,
      elevation: 90,
      lights: [leftLamp],
    });

    expect(groundedLeft.contact).not.toBeNull();
    expect(groundedLeft.casts).toHaveLength(1);
    expect(groundedLeft.casts[0].cx).toBeGreaterThan(800);
    expect(groundedRight.casts[0].cx).toBeLessThan(800);
    expect(lifted.contact).toBeNull();
    expect(lifted.casts[0].opacity).toBeLessThan(groundedLeft.casts[0].opacity);
  });

  it('draws contact and cast shadows onto a 2D context with balanced save/restore calls', () => {
    let depth = 0;
    let fills = 0;
    const mockCtx: ShadowCanvasContext = {
      fillStyle: '',
      globalAlpha: 1,
      save() {
        depth++;
      },
      restore() {
        depth--;
      },
      translate() {},
      transform() {},
      scale() {},
      beginPath() {},
      arc() {},
      fill() {
        fills++;
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
    };

    const plan = castShadow(mockCtx, {
      x: 500,
      floorY: 850,
      width: 120,
      height: 180,
      lights: presetLights('studio', 0),
    });

    expect(depth).toBe(0);
    expect(fills).toBe(plan.casts.length + (plan.contact ? 1 : 0));
    expect(fills).toBeGreaterThanOrEqual(2);
  });

  it('generates deterministic presets, neighbor bounce lights, and film grain', () => {
    const policeA = presetLights('police', 0);
    const policeB = presetLights('police', 9);
    expect(policeA).toHaveLength(2);
    expect(policeA[0].power).not.toBeCloseTo(policeB[0].power, 2);

    const bounce = neighborBounceLights({ x: 400, y: 600, width: 120, height: 180 }, [
      {
        x: 540,
        y: 610,
        width: 100,
        height: 160,
        edgeColors: [
          [255, 40, 40],
          [255, 40, 40],
        ],
      },
    ]);
    expect(bounce).toHaveLength(1);
    expect(bounce[0].color[0]).toBe(255);
    expect(bounce[0].color[2]).toBeLessThan(80);

    const grainA = filmGrainTile(32);
    const grainB = filmGrainTile(32);
    expect(Array.from(grainA.data)).toEqual(Array.from(grainB.data));
  });
});
