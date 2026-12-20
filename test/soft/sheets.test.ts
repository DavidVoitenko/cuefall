import { describe, expect, it } from 'vitest';
import { drawSheet, drawSheets, simulateSheets } from '../../src/soft/sheets';

function createSheetMockContext() {
  let fillCalls = 0;
  let finiteVertices = true;
  const gradient = { addColorStop() {} };
  const check = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) finiteVertices = false;
  };
  const ctx = {
    canvas: { width: 1920, height: 1080 },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save() {},
    restore() {},
    translate(x: number, y: number) {
      check(x, y);
    },
    scale(x: number, y: number) {
      check(x, y);
    },
    transform() {},
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      check(x, y);
    },
    lineTo(x: number, y: number) {
      check(x, y);
    },
    fillRect() {
      fillCalls++;
    },
    fill() {
      fillCalls++;
    },
    stroke() {},
    createRadialGradient() {
      return gradient;
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    status: () => ({ fillCalls, finiteVertices }),
  };
}

describe('simulateSheets', () => {
  it('keeps sheets stacked before gustAt and blows them in the wind direction after', () => {
    const right = simulateSheets({
      count: 24,
      gustAt: 20,
      direction: 1,
      duration: 90,
      x: 600,
      floor: 920,
      remaining: 0.25,
    });
    const left = simulateSheets({
      count: 24,
      gustAt: 20,
      direction: -1,
      duration: 90,
      x: 1320,
      floor: 920,
      remaining: 0.25,
    });

    for (const track of right.sheets) {
      expect(track.liftAt).toBeGreaterThan(20);
      const before = right.poseAt(track.index, 19);
      expect(Math.abs(before.x - 600)).toBeLessThan(12);
    }

    const liftedRight = right.sheets.filter((s) => s.liftAt < 90);
    const stayedRight = right.sheets.filter((s) => s.liftAt >= 90);
    expect(stayedRight.length).toBe(6);
    expect(liftedRight.length).toBe(18);

    const avgRightX =
      liftedRight.reduce((sum, s) => sum + right.poseAt(s.index, 85).x, 0) / liftedRight.length;
    expect(avgRightX).toBeGreaterThan(800);

    const liftedLeft = left.sheets.filter((s) => s.liftAt < 90);
    const avgLeftX =
      liftedLeft.reduce((sum, s) => sum + left.poseAt(s.index, 85).x, 0) / liftedLeft.length;
    expect(avgLeftX).toBeLessThan(1120);
  });

  it('never drops sheets below the floor and stays bit-for-bit deterministic', () => {
    const opts = {
      count: 16,
      gustAt: 12,
      direction: 1 as const,
      duration: 80,
      floor: 900,
      strayCount: 4,
    };
    const runA = simulateSheets(opts);
    const runB = simulateSheets(opts);

    for (let i = 0; i < runA.sheets.length; i++) {
      expect(Array.from(runA.sheets[i].data)).toEqual(Array.from(runB.sheets[i].data));
      for (let f = 0; f <= 80; f++) {
        expect(runA.poseAt(i, f).y).toBeLessThanOrEqual(900 + 1);
      }
    }
  });

  it('draws individual and stacked sheets with finite geometry', () => {
    const sim = simulateSheets({
      count: 10,
      gustAt: 10,
      direction: 1,
      duration: 40,
    });

    const { ctx, status } = createSheetMockContext();
    drawSheet(ctx, sim.poseAt(0, 25), { floor: sim.floor });
    drawSheets(ctx, sim, 25);

    const { fillCalls, finiteVertices } = status();
    expect(finiteVertices).toBe(true);
    expect(fillCalls).toBeGreaterThan(30);
  });
});
