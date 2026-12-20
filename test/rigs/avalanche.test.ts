import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { avalanche } from '../../src/rigs/avalanche';

function assertNoNaNAndSprites(sim: Simulation): void {
  expect(Number.isFinite(sim.stretch)).toBe(true);
  for (const value of Object.values(sim.landed)) {
    expect(Number.isFinite(value)).toBe(true);
  }
  for (let frame = 0; frame <= sim.duration; frame += 5) {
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

describe('avalanche rig', () => {
  it('lands first and buried cues within 0.5 frame across three different cue sets with no NaN', () => {
    const cueSets = [
      { cues: { first: 18, buried: 42 }, duration: 95 },
      { cues: { first: 20, buried: 66 }, duration: 120 },
      { cues: { first: 15, buried: 92 }, duration: 145 },
    ];

    for (const entry of cueSets) {
      const sim = solve({
        rig: avalanche({ count: 110 }),
        cues: entry.cues,
        duration: entry.duration,
      });
      expect(Math.abs(sim.landed.first - entry.cues.first)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sim.landed.buried - entry.cues.buried)).toBeLessThanOrEqual(0.5);
      assertNoNaNAndSprites(sim);
    }
  });

  it('builds a three-layer pile around the obstacle and supports bare-floor mode', () => {
    const sim = solve({
      rig: avalanche({ count: 120, coinSprites: ['gold-coin', 'silver-coin'] }),
      cues: { first: 20, buried: 60 },
      duration: 110,
    });

    const atBuried = sim.at(60);
    expect(atBuried.some((b) => b.name === 'floor-back')).toBe(true);
    expect(atBuried.some((b) => b.name === 'floor-mid')).toBe(true);
    expect(atBuried.some((b) => b.name === 'floor-front')).toBe(true);
    expect(atBuried.some((b) => b.name === 'obstacle')).toBe(true);

    const visibleCoins = atBuried.filter((b) => b.name.startsWith('coin-') && b.visible);
    expect(visibleCoins.length).toBeGreaterThan(60);
    const leftSide = visibleCoins.filter((b) => b.x < 960).length;
    const rightSide = visibleCoins.filter((b) => b.x > 960).length;
    expect(leftSide).toBeGreaterThan(15);
    expect(rightSide).toBeGreaterThan(15);

    const bareSim = solve({
      rig: avalanche({ count: 100, obstacle: null }),
      cues: { first: 22, buried: 58 },
      duration: 100,
    });
    expect(Math.abs(bareSim.landed.first - 22)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(bareSim.landed.buried - 58)).toBeLessThanOrEqual(0.5);
    expect(bareSim.at(58).some((b) => b.name === 'obstacle')).toBe(false);
  });

  it('is deterministic across repeated solves', () => {
    const opts = {
      rig: avalanche({ count: 100, seed: 23 }),
      cues: { first: 20, buried: 55 },
      duration: 95,
    };
    const runA = solve(opts);
    const runB = solve(opts);
    expect(runA.landed).toEqual(runB.landed);
    expect(runA.at(55)).toEqual(runB.at(55));
  });
});
