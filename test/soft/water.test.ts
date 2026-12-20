import { describe, expect, it } from 'vitest';
import { drawWater, simulateWater } from '../../src/soft/water';

function createDrawMockContext() {
  let fillCalls = 0;
  let strokeCalls = 0;
  const gradient = { addColorStop() {} };
  const ctx = {
    canvas: { width: 1200, height: 960 },
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    clip() {},
    fillRect() {
      fillCalls++;
    },
    fill() {
      fillCalls++;
    },
    stroke() {
      strokeCalls++;
    },
    createLinearGradient() {
      return gradient;
    },
    createRadialGradient() {
      return gradient;
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    counts: () => ({ fillCalls, strokeCalls }),
  };
}

describe('simulateWater', () => {
  it('conserves water volume within +-2% across pour, wave, and floating bodies', () => {
    const width = 1200;
    const floor = 900;
    const level = 550;
    const expectedVolume = width * (floor - level);

    const water = simulateWater({
      width,
      floor,
      level,
      pourX: 240,
      pourAt: 8,
      waveAt: 24,
      floats: [
        { name: 'crate', x: 560, y: 490, width: 100, height: 64, density: 0.45 },
        { name: 'anchor', x: 860, y: 490, radius: 32, density: 2.3 },
      ],
      duration: 120,
    });

    let maxWaveDisplacement = 0;
    for (let f = 0; f <= 120; f++) {
      const vol = water.volumeAt(f);
      const relError = Math.abs(vol - expectedVolume) / expectedVolume;
      expect(relError).toBeLessThanOrEqual(0.02);

      const frame = water.at(f);
      for (let i = 0; i < frame.surface.length; i++) {
        maxWaveDisplacement = Math.max(maxWaveDisplacement, Math.abs(frame.surface[i] - level));
      }
    }
    expect(maxWaveDisplacement).toBeGreaterThan(25);
  });

  it('keeps light bodies afloat and sinks heavy bodies to the floor', () => {
    const floor = 900;
    const level = 540;

    const water = simulateWater({
      width: 1200,
      floor,
      level,
      floats: [
        { name: 'cork', x: 420, y: 440, width: 110, height: 60, density: 0.35 },
        { name: 'iron', x: 780, y: 440, radius: 34, density: 2.5 },
      ],
      duration: 130,
    });

    const end = water.at(130);
    const cork = end.floats[0];
    const iron = end.floats[1];

    expect(cork.y).toBeGreaterThan(level - 80);
    expect(cork.y).toBeLessThan(level + 60);
    expect(cork.submerged).toBeGreaterThan(0.15);
    expect(cork.submerged).toBeLessThan(0.8);

    expect(iron.y).toBeGreaterThan(floor - iron.radius - 8);
    expect(iron.y).toBeLessThanOrEqual(floor - iron.radius + 1);
    expect(iron.submerged).toBeGreaterThan(0.95);
  });

  it('launches the travelling wave on waveAt and stays deterministic', () => {
    const opts = {
      width: 1200,
      floor: 900,
      level: 560,
      pourX: 180,
      waveAt: 15,
      duration: 60,
    };

    const runA = simulateWater(opts);
    const runB = simulateWater(opts);

    expect(Math.abs(runA.surfaceAt(14, 180) - 560)).toBeLessThan(1e-6);
    expect(Math.abs(runA.surfaceAt(18, 220) - 560)).toBeGreaterThan(15);
    expect(Array.from(runA.at(45).surface)).toEqual(Array.from(runB.at(45).surface));
  });

  it('draws water layers, pour stream, splashes, and floats onto Canvas 2D', () => {
    const water = simulateWater({
      width: 1200,
      floor: 900,
      level: 560,
      pourX: 260,
      pourAt: 5,
      waveAt: 20,
      floats: [{ name: 'box', x: 600, y: 480, width: 90, height: 50, density: 0.5 }],
      duration: 50,
    });

    const { ctx, counts } = createDrawMockContext();
    drawWater(ctx, water, 28);
    const { fillCalls, strokeCalls } = counts();
    expect(fillCalls).toBeGreaterThan(10);
    expect(strokeCalls).toBeGreaterThan(10);
  });
});
