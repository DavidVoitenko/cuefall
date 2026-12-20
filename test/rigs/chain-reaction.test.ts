import { describe, expect, it } from 'vitest';
import { solve, type Simulation } from '../../src/core';
import { chainReaction } from '../../src/rigs/chain-reaction';
import { counterweight } from '../../src/rigs/counterweight';
import { drop } from '../../src/rigs/drop';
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

describe('chainReaction rig', () => {
  it('triggers a latched counterweight via direct collision across three cue sets', () => {
    const cueSets = [
      { '0.impact': 20, '1.impact': 52 },
      { '0.impact': 16, '1.impact': 38 },
      { '0.impact': 25, '1.impact': 88 },
    ];

    for (const cues of cueSets) {
      const sim = solve({
        rig: chainReaction([
          drop({
            name: 'trigger-weight',
            x: 1280,
            surfaceY: 220,
            dropHeight: 160,
            width: 120,
            height: 120,
            material: 'metal',
          }),
          counterweight({
            direction: 'right',
            heavyX: 1280,
            lightX: 640,
            autoRelease: false,
          }),
        ]),
        cues,
        duration: 120,
      });

      expect(Math.abs(sim.landed['0.impact'] - cues['0.impact'])).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sim.landed['1.impact'] - cues['1.impact'])).toBeLessThanOrEqual(0.5);
      assertFiniteAndSprites(sim);

      const startLight = sim.at(0).find((b) => b.name === 'light')!;
      const endLight = sim.at(cues['1.impact'] + 2).find((b) => b.name === 'light')!;
      expect(endLight.y).toBeLessThan(startLight.y - 300);
    }
  });

  it('supports waitFor event handoff between independent mechanisms in one world', () => {
    const cues = { 'pulley.release': 10, 'pulley.impact': 42, 'tower.collapse': 80 };
    const sim = solve({
      rig: chainReaction([
        { id: 'pulley', rig: counterweight({ lightX: 420, heavyX: 820 }) },
        { id: 'tower', rig: tower({ x: 1440 }), waitFor: 'pulley.impact' },
      ]),
      cues,
      duration: 120,
    });

    for (const [name, target] of Object.entries(cues)) {
      expect(Math.abs(sim.landed[name] - target)).toBeLessThanOrEqual(0.5);
    }
    assertFiniteAndSprites(sim);

    const topAtImpact = sim.at(40).find((b) => b.name === 'block-8-1')!;
    const topAfterCollapse = sim.at(84).find((b) => b.name === 'block-8-1')!;
    expect(topAfterCollapse.y).toBeGreaterThan(topAtImpact.y + 200);
  });
});
