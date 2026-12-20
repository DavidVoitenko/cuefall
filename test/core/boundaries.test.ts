import { describe, expect, it } from 'vitest';
import { chainReaction, counterweight, drop, rect, solve, wreckingBall, type Rig } from '../../src';

const fixedDoubleDrop: Rig = {
  name: 'fixed-double-drop',
  build(stage, ctx) {
    const floor = stage.world.add({
      name: 'floor',
      outline: rect(1800, 80),
      x: ctx.width / 2,
      y: ctx.floor + 40,
      fixed: true,
      material: 'stone',
    });
    const first = stage.world.add({
      name: 'first',
      outline: rect(70, 70),
      x: ctx.width / 2 - 140,
      y: ctx.floor - 35 - 240,
      material: 'wood',
    });
    const second = stage.world.add({
      name: 'second',
      outline: rect(70, 70),
      x: ctx.width / 2 + 140,
      y: ctx.floor - 35 - 600,
      material: 'metal',
    });
    stage.events.first = stage.world.firstContact(first.name, floor.name);
    stage.events.second = stage.world.firstContact(second.name, floor.name);
  },
};

describe('solve boundary validation and error reporting', () => {
  it('rejects zero, negative, and non-finite durations', () => {
    for (const duration of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => solve({ rig: drop(), cues: {}, duration })).toThrow(/duration/i);
    }
  });

  it('allows cues at frame 0 and at frame === duration', () => {
    const atZero = solve({ rig: wreckingBall(), cues: { hit: 0 }, duration: 120 });
    expect(Math.abs(atZero.landed.hit - 0)).toBeLessThanOrEqual(0.5);
    expect(atZero.hits.some((h) => Math.abs(h.frame) <= 0.5)).toBe(true);
    expect(atZero.at(0).every((b) => Number.isFinite(b.x) && Number.isFinite(b.y))).toBe(true);
    expect(atZero.at(120).every((b) => Number.isFinite(b.x) && Number.isFinite(b.y))).toBe(true);

    const atEnd = solve({ rig: wreckingBall(), cues: { hit: 120 }, duration: 120 });
    expect(Math.abs(atEnd.landed.hit - 120)).toBeLessThanOrEqual(0.5);
    expect(atEnd.hits.some((h) => Math.abs(h.frame - 120) <= 0.5)).toBe(true);
    expect(atEnd.at(0).every((b) => Number.isFinite(b.x) && Number.isFinite(b.y))).toBe(true);
    expect(atEnd.at(120).every((b) => Number.isFinite(b.x) && Number.isFinite(b.y))).toBe(true);
  });

  it('rejects unknown cue names immediately with the list of available cues', () => {
    expect(() => solve({ rig: wreckingBall(), cues: { smash: 48 }, duration: 120 })).toThrow(
      /Unknown cue "smash".*Available cues: hit/,
    );

    expect(() =>
      solve({
        rig: chainReaction([drop(), counterweight()]),
        cues: { impact: 30 },
        duration: 120,
      }),
    ).toThrow(/Unknown cue "impact".*Available cues:.*0\.impact.*1\.impact/);
  });

  it('reports reversed cue order clearly instead of a bogus single-frame range', () => {
    expect(() =>
      solve({ rig: fixedDoubleDrop, cues: { second: 20, first: 40 }, duration: 90 }),
    ).toThrow(/occurs before "second"/);
  });

  it('never reports an inverted reachable range when earliest reachable frame exceeds duration', () => {
    expect(() =>
      solve({ rig: fixedDoubleDrop, cues: { first: 28, second: 29 }, duration: 30 }),
    ).toThrow(/earliest reachable frame:/);
  });

  it('enforces maxStretch and maxSimFrames options', () => {
    const ok = solve({
      rig: fixedDoubleDrop,
      cues: { first: 20, second: 36 },
      duration: 80,
      maxStretch: 2.3,
    });
    expect(ok.stretch).toBeGreaterThan(1.1);

    expect(() =>
      solve({
        rig: fixedDoubleDrop,
        cues: { first: 20, second: 36 },
        duration: 80,
        maxStretch: 1.1,
      }),
    ).toThrow(/stretch limits/i);

    expect(() =>
      solve({
        rig: drop({ dropHeight: 500 }),
        cues: { impact: 30 },
        duration: 80,
        maxSimFrames: 4,
      }),
    ).toThrow(/impact.*never occurred/i);

    expect(() =>
      solve({ rig: drop(), cues: { impact: 20 }, duration: 60, maxStretch: 0.5 }),
    ).toThrow(/maxStretch/i);
  });
});
