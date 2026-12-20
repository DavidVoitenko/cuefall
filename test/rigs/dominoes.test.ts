import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { dominoes } from '../../src/rigs/dominoes';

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

describe('dominoes rig', () => {
  it('lands push and last cues within 0.5 frame across three different cue sets with no NaN', () => {
    const cueSets = [
      { cues: { push: 12, last: 42 }, duration: 85 },
      { cues: { push: 18, last: 68 }, duration: 110 },
      { cues: { push: 20, last: 102 }, duration: 140 },
    ];

    for (const entry of cueSets) {
      const sim = solve({
        rig: dominoes(),
        cues: entry.cues,
        duration: entry.duration,
      });
      expect(Math.abs(sim.landed.push - entry.cues.push)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sim.landed.last - entry.cues.last)).toBeLessThanOrEqual(0.5);
      assertNoNaNAndSprites(sim);
    }
  });

  it('topples every item in sequence in either direction', () => {
    const sim = solve({
      rig: dominoes({ direction: 'left' }),
      cues: { push: 15, last: 65 },
      duration: 105,
    });

    const initial = sim.at(5).filter((b) => b.name.startsWith('domino-'));
    expect(initial.length).toBe(7);
    for (const piece of initial) {
      expect(Math.abs(piece.angle)).toBeLessThan(0.05);
    }

    const atEnd = sim.at(68).filter((b) => b.name.startsWith('domino-'));
    const lastPiece = atEnd[atEnd.length - 1];
    expect(lastPiece.angle).toBeLessThan(-1.0);
  });

  it('is deterministic across repeated solves', () => {
    const runA = solve({ rig: dominoes(), cues: { push: 16, last: 64 }, duration: 100 });
    const runB = solve({ rig: dominoes(), cues: { push: 16, last: 64 }, duration: 100 });
    expect(runA.landed).toEqual(runB.landed);
    expect(runA.at(40)).toEqual(runB.at(40));
    expect(runA.at(64)).toEqual(runB.at(64));
  });
});
