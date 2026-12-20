import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { cradle } from '../../src/rigs/cradle';

function assertFiniteAndSprites(sim: Simulation, count: number): void {
  for (let f = 0; f <= sim.duration; f += 4) {
    for (const body of sim.at(f)) {
      expect(Number.isFinite(body.x)).toBe(true);
      expect(Number.isFinite(body.y)).toBe(true);
      expect(Number.isFinite(body.angle)).toBe(true);
      expect(body.sprite).toBeDefined();
    }
    const ropes = sim.ropesAt(f);
    expect(ropes.length).toBe(count);
    for (const rope of ropes) {
      for (const [px, py] of rope.points) {
        expect(Number.isFinite(px)).toBe(true);
        expect(Number.isFinite(py)).toBe(true);
      }
    }
  }
}

describe('cradle rig', () => {
  it('hits target cues within 0.5 frame across three cue sets', () => {
    const cueSets: Record<string, number>[] = [{ hit: 28 }, { hit: 54 }, { hit: 24, rebound: 72 }];

    for (const cues of cueSets) {
      const sim = solve({
        rig: cradle({ count: 5 }),
        cues,
        duration: 120,
      });
      for (const [name, target] of Object.entries(cues)) {
        expect(Math.abs(sim.landed[name] - target)).toBeLessThanOrEqual(0.5);
      }
      assertFiniteAndSprites(sim, 5);
    }
  });

  it('transfers momentum from the first ball to the last ball on hit', () => {
    const sim = solve({
      rig: cradle({ count: 5, ballSize: 140, direction: 'right' }),
      cues: { hit: 30 },
      duration: 90,
    });

    const before = sim.at(8);
    const firstBefore = before.find((b) => b.name === 'ball-0')!;
    const secondBefore = before.find((b) => b.name === 'ball-1')!;
    const lastBefore = before.find((b) => b.name === 'ball-4')!;
    const prevBefore = before.find((b) => b.name === 'ball-3')!;
    expect(secondBefore.x - firstBefore.x).toBeGreaterThan(180);
    expect(Math.abs(lastBefore.x - prevBefore.x - 140)).toBeLessThan(8);

    const after = sim.at(48);
    const firstAfter = after.find((b) => b.name === 'ball-0')!;
    const secondAfter = after.find((b) => b.name === 'ball-1')!;
    const lastAfter = after.find((b) => b.name === 'ball-4')!;
    const prevAfter = after.find((b) => b.name === 'ball-3')!;
    expect(Math.abs(secondAfter.x - firstAfter.x - 140)).toBeLessThan(8);
    expect(lastAfter.x - prevAfter.x).toBeGreaterThan(180);

    expect(sim.hits.some((h) => Math.abs(h.frame - 30) <= 0.5)).toBe(true);
  });
});
