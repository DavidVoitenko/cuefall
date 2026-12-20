import { describe, expect, it } from 'vitest';
import { World, bodyOrigin, bodyToWorld, hypot2, rect } from '../../src/core';

describe('World standalone physics', () => {
  it('keeps a stack of five crates completely still', () => {
    const world = new World();
    const floorTop = 900;
    world.add({
      name: 'floor',
      outline: rect(1200, 80),
      x: 600,
      y: floorTop + 40,
      fixed: true,
      material: 'stone',
    });

    const boxSize = 60;
    const crates = Array.from({ length: 5 }, (_, i) =>
      world.add({
        name: `crate-${i}`,
        outline: rect(boxSize, boxSize),
        x: 600,
        y: floorTop - boxSize / 2 - i * boxSize,
        material: 'wood',
      }),
    );

    const initialY = crates.map((b) => b.y);

    for (let f = 0; f < 180; f++) world.step();

    for (let i = 0; i < crates.length; i++) {
      const b = crates[i];
      expect(Math.abs(b.x - 600)).toBeLessThan(1.5);
      expect(Math.abs(b.y - initialY[i])).toBeLessThan(3);
      expect(Math.abs(b.angle)).toBeLessThan(0.03);
      expect(Math.abs(b.vx) + Math.abs(b.vy)).toBeLessThan(0.2);
      expect(b.sleeping).toBe(true);
    }
  });

  it('supports pin and rope constraints and records contacts', () => {
    const world = new World();
    const anchor = world.add({
      name: 'anchor',
      outline: rect(20, 20),
      x: 400,
      y: 100,
      fixed: true,
    });
    const bob = world.add({
      name: 'bob',
      radius: 25,
      x: 560,
      y: 100,
      material: 'metal',
    });
    const wall = world.add({
      name: 'wall',
      outline: rect(40, 400),
      x: 340,
      y: 260,
      fixed: true,
      material: 'stone',
    });

    const ropeLen = 160;
    world.rope(anchor, [0, 0], bob, [0, 0], ropeLen);

    for (let f = 0; f < 60; f++) {
      world.step();
      const dist = hypot2(bob.x - anchor.x, bob.y - anchor.y);
      expect(dist).toBeLessThanOrEqual(ropeLen + 4);
    }

    expect(world.contacts.some((c) => c.a === 'bob' && c.b === wall.name)).toBe(true);
  });

  it('keeps a pinned plank attached to its pivot while swinging', () => {
    const world = new World();
    const pivot = world.add({
      name: 'pivot',
      outline: rect(16, 16),
      x: 500,
      y: 200,
      fixed: true,
    });
    const plank = world.add({
      name: 'plank',
      outline: rect(200, 20),
      x: 600,
      y: 200,
      material: 'wood',
    });
    world.pin(pivot, [0, 0], plank, [-100, 0]);

    for (let f = 0; f < 45; f++) {
      world.step();
      const jointPoint = bodyToWorld(plank, [-100, 0]);
      const gap = hypot2(jointPoint[0] - pivot.x, jointPoint[1] - pivot.y);
      expect(gap).toBeLessThan(3);
    }
    expect(plank.angle).toBeGreaterThan(0.5);
    expect(bodyOrigin(plank)[1]).toBeGreaterThan(200);
  });
});
