import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { seesaw } from '../../src/rigs/seesaw';

function assertNoNaNAndSprites(sim: Simulation): void {
  expect(Number.isFinite(sim.stretch)).toBe(true);
  for (const value of Object.values(sim.landed)) {
    expect(Number.isFinite(value)).toBe(true);
  }
  for (let frame = 0; frame <= sim.duration; frame += 3) {
    for (const body of sim.at(frame)) {
      expect(Number.isFinite(body.x)).toBe(true);
      expect(Number.isFinite(body.y)).toBe(true);
      expect(Number.isFinite(body.angle)).toBe(true);
      expect(body.sprite).toBeDefined();
      expect(body.sprite!.id.length).toBeGreaterThan(0);
      expect(body.sprite!.width).toBeGreaterThan(0);
      expect(body.sprite!.height).toBeGreaterThan(0);
    }
  }
}

describe('seesaw rig', () => {
  it('lands launch and land cues within 0.5 frame across three different cue sets with no NaN', () => {
    const cueSets = [
      { cues: { launch: 24, land: 44 }, duration: 90 },
      { cues: { launch: 28, land: 72 }, duration: 115 },
      { cues: { launch: 30, land: 104 }, duration: 145 },
    ];

    for (const entry of cueSets) {
      const sim = solve({
        rig: seesaw(),
        cues: entry.cues,
        duration: entry.duration,
      });
      expect(Math.abs(sim.landed.launch - entry.cues.launch)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sim.landed.land - entry.cues.land)).toBeLessThanOrEqual(0.5);
      assertNoNaNAndSprites(sim);
    }
  });

  it('launches the flyer upward and lands it near an elevated target pad', () => {
    const target: readonly [number, number] = [380, 740];
    const sim = solve({
      rig: seesaw({ weightSide: 'right', landAt: target, flips: 1 }),
      cues: { launch: 26, land: 70 },
      duration: 110,
    });

    const atLaunch = sim.at(26).find((b) => b.name === 'flyer')!;
    const atApex = sim.at(48).find((b) => b.name === 'flyer')!;
    const atLand = sim.at(70).find((b) => b.name === 'flyer')!;
    const pad = sim.at(70).find((b) => b.name === 'pad');

    expect(pad).toBeDefined();
    expect(atApex.y).toBeLessThan(atLaunch.y - 180);
    expect(Math.abs(atLand.x - target[0])).toBeLessThan(35);
    expect(Math.abs(atLand.y - (target[1] - 80))).toBeLessThan(35);
  });

  it('is deterministic across repeated solves', () => {
    const runA = solve({ rig: seesaw(), cues: { launch: 28, land: 68 }, duration: 110 });
    const runB = solve({ rig: seesaw(), cues: { launch: 28, land: 68 }, duration: 110 });
    expect(runA.landed).toEqual(runB.landed);
    expect(runA.at(48)).toEqual(runB.at(48));
    expect(runA.at(68)).toEqual(runB.at(68));
  });
});
