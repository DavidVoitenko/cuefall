import { describe, expect, it } from 'vitest';
import { hypot2, solve, type Simulation } from '../../src/core';
import { chainSnap } from '../../src/rigs/chain-snap';

function assertFiniteAndSprites(sim: Simulation): void {
  for (let f = 0; f <= sim.duration; f += 4) {
    for (const body of sim.at(f)) {
      expect(Number.isFinite(body.x)).toBe(true);
      expect(Number.isFinite(body.y)).toBe(true);
      expect(Number.isFinite(body.angle)).toBe(true);
      expect(body.sprite).toBeDefined();
    }
  }
}

describe('chainSnap rig', () => {
  it('hits snap and impact within 0.5 frame across three cue sets', () => {
    const cueSets = [
      { snap: 20, impact: 40 },
      { snap: 15, impact: 26 },
      { snap: 35, impact: 68 },
    ];

    for (const cues of cueSets) {
      const sim = solve({
        rig: chainSnap(),
        cues,
        duration: 110,
      });
      expect(Math.abs(sim.landed.snap - cues.snap)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sim.landed.impact - cues.impact)).toBeLessThanOrEqual(0.5);
      assertFiniteAndSprites(sim);
    }
  });

  it('severs the chain at snap and drops the load onto the floor', () => {
    const sim = solve({
      rig: chainSnap({ links: 6, breakAt: 0.5 }),
      cues: { snap: 20, impact: 40 },
      duration: 80,
    });

    const before = sim.at(18);
    const loadBefore = before.find((b) => b.name === 'load')!;
    const upperBefore = before.find((b) => b.name === 'link-2')!;
    const lowerBefore = before.find((b) => b.name === 'link-3')!;
    expect(loadBefore.y).toBeLessThan(946 - 160);
    expect(hypot2(lowerBefore.x - upperBefore.x, lowerBefore.y - upperBefore.y)).toBeLessThan(90);

    const after = sim.at(42);
    const loadAfter = after.find((b) => b.name === 'load')!;
    const upperAfter = after.find((b) => b.name === 'link-2')!;
    const lowerAfter = after.find((b) => b.name === 'link-3')!;
    expect(loadAfter.y).toBeGreaterThan(946 - 130);
    expect(hypot2(lowerAfter.x - upperAfter.x, lowerAfter.y - upperAfter.y)).toBeGreaterThan(150);
  });
});
