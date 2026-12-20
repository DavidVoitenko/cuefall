import { describe, expect, it } from 'vitest';
import {
  polygonArea,
  rect,
  shatter,
  solve,
  type Rig,
  type Simulation,
  type Vec2,
} from '../../src/core';

const dropCrateRig: Rig = {
  name: 'crate-drop',
  variants: () => [260, 420, 600],
  build(stage, ctx, dropHeight) {
    stage.world.add({
      name: 'floor',
      outline: rect(1800, 80),
      x: ctx.width / 2,
      y: ctx.floor + 40,
      fixed: true,
      material: 'stone',
    });
    stage.world.add({
      name: 'crate',
      outline: rect(80, 80),
      x: ctx.width / 2,
      y: ctx.floor - 40 - dropHeight,
      material: 'wood',
    });
    stage.events.hit = stage.world.firstContact('crate', 'floor');
  },
};

const doubleDropRig: Rig = {
  name: 'double-drop',
  variants: () => [180, 340, 560],
  build(stage, ctx, secondExtraHeight) {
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
      y: ctx.floor - 35 - 240 - secondExtraHeight,
      material: 'metal',
    });
    stage.ropes.push({
      width: 6,
      nodes: [[ctx.width / 2 - 140, 40], { body: first.index, at: [0, -35] }],
    });
    stage.events.first = stage.world.firstContact(first.name, floor.name);
    stage.events.second = stage.world.firstContact(second.name, floor.name);
  },
};

function serializeSimulation(sim: Simulation): string {
  const frames = [];
  for (let f = 0; f <= sim.duration; f += 5) {
    frames.push({ f, bodies: sim.at(f), ropes: sim.ropesAt(f) });
  }
  return JSON.stringify({
    duration: sim.duration,
    landed: sim.landed,
    stretch: sim.stretch,
    hits: sim.hits,
    frames,
  });
}

describe('solve timeline and cue alignment', () => {
  it('lands a crate drop within 0.5 frame for five different target frames', () => {
    const targets = [20, 35, 52, 74, 96];
    for (const target of targets) {
      const sim = solve({
        rig: dropCrateRig,
        cues: { hit: target },
        duration: 120,
      });
      expect(Math.abs(sim.landed.hit - target)).toBeLessThanOrEqual(0.5);
      const floorHit = sim.hits.find((h) => h.a === 'crate' || h.b === 'crate');
      expect(floorHit).toBeDefined();
      expect(Math.abs(floorHit!.frame - target)).toBeLessThanOrEqual(0.5);

      const atImpact = sim.at(target).find((b) => b.name === 'crate')!;
      expect(atImpact.y).toBeGreaterThan(946 - 46);
    }
  });

  it('meets two cues across different spacing intervals', () => {
    const tight = solve({
      rig: doubleDropRig,
      cues: { first: 25, second: 36 },
      duration: 110,
    });
    expect(Math.abs(tight.landed.first - 25)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(tight.landed.second - 36)).toBeLessThanOrEqual(0.5);

    const wide = solve({
      rig: doubleDropRig,
      cues: { first: 25, second: 50 },
      duration: 110,
    });
    expect(Math.abs(wide.landed.first - 25)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(wide.landed.second - 50)).toBeLessThanOrEqual(0.5);
    expect(wide.stretch).toBeGreaterThan(0.43);
    expect(wide.stretch).toBeLessThan(2.31);
  });

  it('produces byte-for-byte identical results across repeated runs', () => {
    const opts = {
      rig: doubleDropRig,
      cues: { first: 28, second: 48 },
      duration: 100,
    };
    const runA = serializeSimulation(solve(opts));
    const runB = serializeSimulation(solve(opts));
    expect(runA).toBe(runB);
  });

  it('returns identical at() and ropesAt() results regardless of call order', () => {
    const sim = solve({
      rig: doubleDropRig,
      cues: { first: 24, second: 42 },
      duration: 90,
    });
    const forward = [0, 12, 24, 36, 42, 60, 85];
    const scrambled = [85, 24, 0, 60, 42, 12, 36];

    const forwardBodies = new Map(forward.map((f) => [f, JSON.stringify(sim.at(f))]));
    const forwardRopes = new Map(forward.map((f) => [f, JSON.stringify(sim.ropesAt(f))]));

    for (const f of scrambled) {
      expect(JSON.stringify(sim.at(f))).toBe(forwardBodies.get(f));
      expect(JSON.stringify(sim.ropesAt(f))).toBe(forwardRopes.get(f));
    }
  });

  it('throws a clear error naming the cue and reachable range when unreachable', () => {
    expect(() =>
      solve({
        rig: doubleDropRig,
        cues: { first: 20, second: 21 },
        duration: 100,
      }),
    ).toThrow(/second.*reachable range/i);

    expect(() =>
      solve({
        rig: dropCrateRig,
        cues: { hit: 180 },
        duration: 120,
      }),
    ).toThrow(/hit.*0\.\.120/i);

    const noHitRig: Rig = {
      name: 'floating',
      build(stage) {
        stage.world.add({
          name: 'floater',
          outline: rect(50, 50),
          x: 500,
          y: 300,
          fixed: true,
        });
        stage.events.never = () => undefined;
      },
    };
    expect(() =>
      solve({
        rig: noHitRig,
        cues: { never: 30 },
        duration: 60,
      }),
    ).toThrow(/never.*reachable range/i);
  });
});

describe('Voronoi shatter', () => {
  it('conserves total polygon area within 1%', () => {
    const shapes: { name: string; poly: Vec2[]; impact: Vec2; count: number }[] = [
      { name: 'slab', poly: rect(300, 180), impact: [-40, 10], count: 24 },
      {
        name: 'pentagon',
        poly: [
          [0, -120],
          [115, -35],
          [70, 105],
          [-70, 105],
          [-115, -35],
        ],
        impact: [20, -10],
        count: 32,
      },
    ];

    for (const item of shapes) {
      const original = polygonArea(item.poly);
      const shards = shatter(item.poly, item.impact, item.count, 13);
      expect(shards.length).toBeGreaterThan(item.count * 0.5);
      const total = shards.reduce((sum, shard) => sum + polygonArea(shard), 0);
      expect(Math.abs(total - original) / original).toBeLessThan(0.01);
    }
  });
});
