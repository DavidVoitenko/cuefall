import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { counterweight } from '../../src/rigs/counterweight';

function assertFiniteAndSprites(sim: Simulation): void {
  for (let f = 0; f <= sim.duration; f += 4) {
    for (const body of sim.at(f)) {
      expect(Number.isFinite(body.x)).toBe(true);
      expect(Number.isFinite(body.y)).toBe(true);
      expect(Number.isFinite(body.angle)).toBe(true);
      expect(body.sprite).toBeDefined();
    }
    const ropes = sim.ropesAt(f);
    expect(ropes.length).toBe(1);
    for (const [px, py] of ropes[0].points) {
      expect(Number.isFinite(px)).toBe(true);
      expect(Number.isFinite(py)).toBe(true);
    }
  }
}

describe('counterweight rig', () => {
  it('hits release and impact within 0.5 frame across three cue sets', () => {
    const cueSets = [
      { release: 15, impact: 48 },
      { release: 10, impact: 32 },
      { release: 20, impact: 85 },
    ];

    for (const cues of cueSets) {
      const sim = solve({
        rig: counterweight(),
        cues,
        duration: 120,
      });
      expect(Math.abs(sim.landed.release - cues.release)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sim.landed.impact - cues.impact)).toBeLessThanOrEqual(0.5);
      assertFiniteAndSprites(sim);
    }
  });

  it('drops the heavy weight to the floor and lifts the light body', () => {
    const sim = solve({
      rig: counterweight({ direction: 'right' }),
      cues: { release: 14, impact: 48 },
      duration: 90,
    });

    const start = sim.at(0);
    const startLight = start.find((b) => b.name === 'light')!;
    const startHeavy = start.find((b) => b.name === 'heavy')!;
    expect(startLight.y).toBeGreaterThan(startHeavy.y);

    const end = sim.at(50);
    const endLight = end.find((b) => b.name === 'light')!;
    const endHeavy = end.find((b) => b.name === 'heavy')!;
    expect(endHeavy.y).toBeGreaterThan(946 - 130);
    expect(endLight.y).toBeLessThan(startLight.y - 300);
  });
});
