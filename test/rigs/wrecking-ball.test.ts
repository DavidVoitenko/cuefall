import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { wreckingBall } from '../../src/rigs/wrecking-ball';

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
    for (const rope of sim.ropesAt(frame)) {
      expect(rope.points.length).toBeGreaterThanOrEqual(2);
      for (const pt of rope.points) {
        expect(Number.isFinite(pt[0])).toBe(true);
        expect(Number.isFinite(pt[1])).toBe(true);
      }
    }
  }
}

describe('wreckingBall rig', () => {
  it('lands the hit cue within 0.5 frame across three different cue sets with no NaN', () => {
    const cueSets = [
      { cues: { hit: 26 }, duration: 90 },
      { cues: { hit: 48 }, duration: 110 },
      { cues: { hit: 76 }, duration: 140 },
    ];

    for (const entry of cueSets) {
      const sim = solve({
        rig: wreckingBall(),
        cues: entry.cues,
        duration: entry.duration,
      });
      expect(Math.abs(sim.landed.hit - entry.cues.hit)).toBeLessThanOrEqual(0.5);
      assertNoNaNAndSprites(sim);
    }
  });

  it('replaces the intact slab with clipped Voronoi shards after impact', () => {
    const hitFrame = 40;
    const sim = solve({
      rig: wreckingBall({ shards: 24, side: 'right' }),
      cues: { hit: hitFrame },
      duration: 100,
    });

    const before = sim.at(hitFrame - 2);
    const slabBefore = before.find((b) => b.name === 'slab')!;
    const shardsBefore = before.filter((b) => b.name.startsWith('shard-') && b.visible);
    expect(slabBefore.visible).toBe(true);
    expect(shardsBefore.length).toBe(0);

    const after = sim.at(hitFrame + 6);
    const slabAfter = after.find((b) => b.name === 'slab')!;
    const shardsAfter = after.filter((b) => b.name.startsWith('shard-') && b.visible);
    expect(slabAfter.visible).toBe(false);
    expect(shardsAfter.length).toBeGreaterThanOrEqual(12);
    for (const shard of shardsAfter) {
      expect(shard.sprite?.clip && shard.sprite.clip.length >= 3).toBe(true);
    }

    const ropes = sim.ropesAt(hitFrame);
    expect(ropes.length).toBe(1);
    expect(ropes[0].points.length).toBe(2);
    expect(ropes[0].sprite?.id).toBe('chain');
  });

  it('is deterministic across repeated solves', () => {
    const runA = solve({ rig: wreckingBall({ seed: 19 }), cues: { hit: 36 }, duration: 90 });
    const runB = solve({ rig: wreckingBall({ seed: 19 }), cues: { hit: 36 }, duration: 90 });
    expect(runA.landed).toEqual(runB.landed);
    expect(runA.at(48)).toEqual(runB.at(48));
    expect(runA.ropesAt(36)).toEqual(runB.ropesAt(36));
  });
});
