import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { tower } from '../../src/rigs/tower';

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

describe('tower rig', () => {
  it('hits pull and collapse within 0.5 frame across three cue sets', () => {
    const cueSets = [
      { pull: 12, collapse: 48 },
      { pull: 10, collapse: 42 },
      { pull: 18, collapse: 74 },
    ];

    for (const cues of cueSets) {
      const sim = solve({
        rig: tower(),
        cues,
        duration: 120,
      });
      expect(Math.abs(sim.landed.pull - cues.pull)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sim.landed.collapse - cues.collapse)).toBeLessThanOrEqual(0.5);
      assertFiniteAndSprites(sim);
    }
  });

  it('stays still until pull, then slides the support block out and topples', () => {
    const sim = solve({
      rig: tower({ rows: 9, direction: 'right' }),
      cues: { pull: 14, collapse: 50 },
      duration: 90,
    });

    const atStart = sim.at(0);
    const atPull = sim.at(13);
    const afterCollapse = sim.at(54);

    const topStart = atStart.find((b) => b.name === 'block-8-1')!;
    const topPull = atPull.find((b) => b.name === 'block-8-1')!;
    const topEnd = afterCollapse.find((b) => b.name === 'block-8-1')!;
    expect(Math.abs(topPull.y - topStart.y)).toBeLessThan(3);
    expect(topEnd.y).toBeGreaterThan(topStart.y + 200);

    const pulledStart = atStart.find((b) => b.name === 'pulled-block')!;
    const pulledEnd = afterCollapse.find((b) => b.name === 'pulled-block')!;
    expect(pulledEnd.x - pulledStart.x).toBeGreaterThan(150);
  });
});
