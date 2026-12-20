import { describe, expect, it } from 'vitest';
import * as cuefall from '../src';
import { solve, wreckingBall } from '../src';

describe('README', () => {
  it('runs the first example as printed', () => {
    for (const hit of [48, 71]) {
      const sim = solve({ rig: wreckingBall(), cues: { hit }, duration: 120 });
      expect(Math.abs(sim.landed.hit - hit)).toBeLessThanOrEqual(0.5);
      expect(sim.at(60).length).toBeGreaterThan(2);
      expect(sim.hits.length).toBeGreaterThan(0);
    }
  });

  it('exports every name the README mentions', () => {
    const names = [
      'wreckingBall',
      'avalanche',
      'dominoes',
      'seesaw',
      'counterweight',
      'chainSnap',
      'tower',
      'cradle',
      'drop',
      'chainReaction',
      'simulateCloth',
      'simulateWater',
      'simulateSheets',
      'createPainter',
      'outlineFromAlpha',
      'normalsFromAlpha',
    ];
    expect(names.filter((name) => !(name in cuefall))).toEqual([]);
  });
});
