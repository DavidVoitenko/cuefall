import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { drop } from '../../src/rigs/drop';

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

describe('drop rig', () => {
  it('hits impact within 0.5 frame across three cue sets', () => {
    const cueSets = [{ impact: 20 }, { impact: 45 }, { impact: 80 }];

    for (const cues of cueSets) {
      const sim = solve({
        rig: drop({ material: 'wood' }),
        cues,
        duration: 110,
      });
      expect(Math.abs(sim.landed.impact - cues.impact)).toBeLessThanOrEqual(0.5);
      assertFiniteAndSprites(sim);
    }
  });

  it('shatters into clipped Voronoi shards right after impact when enabled', () => {
    const sim = solve({
      rig: drop({
        name: 'vase',
        material: 'glass',
        shatter: { count: 16, burst: 20, seed: 11 },
      }),
      cues: { impact: 30 },
      duration: 80,
    });

    expect(Math.abs(sim.landed.impact - 30)).toBeLessThanOrEqual(0.5);
    assertFiniteAndSprites(sim);

    const before = sim.at(26);
    const intactBefore = before.find((b) => b.name === 'vase')!;
    const shardsBefore = before.filter((b) => b.name.startsWith('vase-shard-'));
    expect(intactBefore.visible).toBe(true);
    expect(shardsBefore.every((s) => !s.visible)).toBe(true);

    const after = sim.at(40);
    const intactAfter = after.find((b) => b.name === 'vase')!;
    const shardsAfter = after.filter((b) => b.name.startsWith('vase-shard-'));
    expect(intactAfter.visible).toBe(false);
    expect(shardsAfter.length).toBeGreaterThan(8);
    expect(shardsAfter.every((s) => s.visible && (s.sprite?.clip?.length ?? 0) >= 3)).toBe(true);
  });
});
