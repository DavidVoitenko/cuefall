import {
  clamp,
  rect,
  seededRandom,
  type Body,
  type Rig,
  type RigContext,
  type World,
} from '../core';

export interface TowerOptions {
  x?: number;
  floor?: number;
  /** Number of alternating block/plank levels (minimum 4, defaults to 9). */
  rows?: number;
  width?: number;
  blockHeight?: number;
  plankHeight?: number;
  /** Even row index whose outer block is yanked out (defaults to 2). */
  pullRow?: number;
  /** Side toward which the block is pulled (defaults to `'right'`). */
  direction?: 'left' | 'right';
  blockSpriteId?: string;
  plankSpriteId?: string;
  pulledName?: string;
  /** Simulated frame to start the pull (defaults to 4). */
  pullAt?: number;
  seed?: number;
}

function ensureFloor(world: World, ctx: RigContext, floorY: number): Body {
  const existing = world.bodies.find((b) => b.name === 'floor' && Math.abs(b.minY - floorY) < 2);
  if (existing) return existing;
  return world.add({
    name: 'floor',
    outline: rect(ctx.width * 4, 400),
    x: ctx.width / 2,
    y: floorY + 200,
    fixed: true,
    material: { friction: 0.7, bounce: 0.1, density: 4 },
    sprite: { id: 'floor', width: ctx.width * 4, height: 400 },
  });
}

function buildTowerStack(
  world: World,
  options: {
    x: number;
    floorY: number;
    rows: number;
    width: number;
    blockH: number;
    plankH: number;
    pullRow: number;
    side: number;
    friction: number;
    blockSpriteId: string;
    plankSpriteId: string;
    pulledName: string;
    seed: number;
  },
): { pulled: Body; topBlock: Body; totalHeight: number; pullInertiaRatio: number } {
  const blockW = options.width / 3 - 4;
  const material = { friction: options.friction, bounce: 0.04, density: 0.8 };
  let cursorY = options.floorY;
  let pulled: Body | undefined;
  let topBlock: Body | undefined;

  for (let row = 0; row < options.rows; row++) {
    const isBlocks = row % 2 === 0;
    const rowH = isBlocks ? options.blockH : options.plankH;
    const jitter = (seededRandom(row, options.seed) - 0.5) * 6;
    const rowY = cursorY - rowH / 2;
    cursorY -= rowH;

    if (!isBlocks) {
      const plank = world.add({
        name: `plank-${row}`,
        outline: rect(options.width, rowH),
        x: options.x + jitter,
        y: rowY,
        sleeping: true,
        material,
        sprite: { id: options.plankSpriteId, width: options.width, height: rowH },
      });
      if (row === options.rows - 1) topBlock = plank;
      continue;
    }

    // Omit the centre block on the pull row so removing one outer support leaves an overhang.
    const cols = row === options.pullRow ? [-1, 1] : [-1, 0, 1];
    for (const col of cols) {
      const isPulled = row === options.pullRow && col === options.side;
      const body = world.add({
        name: isPulled ? options.pulledName : `block-${row}-${col + 1}`,
        outline: rect(blockW, rowH),
        x: options.x + jitter + (col * options.width) / 3,
        y: rowY,
        sleeping: true,
        material,
        sprite: { id: options.blockSpriteId, width: blockW, height: rowH },
      });
      if (isPulled) pulled = body;
      if (row === options.rows - 1 && (col === 0 || topBlock === undefined)) {
        topBlock = body;
      }
    }
  }

  const target = pulled!;
  return {
    pulled: target,
    topBlock: topBlock!,
    totalHeight: options.floorY - cursorY,
    pullInertiaRatio: target.invInertia / target.invMass,
  };
}

/**
 * A stacked tower of alternating planks and crates: one lower support block is yanked
 * out horizontally, causing the upper section to overhang and collapse.
 *
 * Cues: `pull`, `collapse`.
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: tower({ rows: 9, direction: 'right' }),
 *   cues: { pull: 12, collapse: 48 },
 *   duration: 100,
 * });
 * ```
 */
export function tower(options: TowerOptions = {}): Rig {
  return {
    name: 'tower',
    variants: () => [0.26, 0.16, 0.36, 0.1, 0.48, 0.22],
    build(stage, ctx, friction) {
      const { world } = stage;
      const floorY = options.floor ?? ctx.floor;
      ensureFloor(world, ctx, floorY);

      const rows = Math.max(4, Math.round(options.rows ?? 9));
      const width = options.width ?? 450;
      const side = options.direction === 'left' ? -1 : 1;
      const maxEvenRow = Math.floor((rows - 2) / 2) * 2;
      const pullRow = clamp(Math.floor((options.pullRow ?? 2) / 2) * 2, 0, Math.max(0, maxEvenRow));

      const { pulled, topBlock, totalHeight, pullInertiaRatio } = buildTowerStack(world, {
        x: options.x ?? ctx.width / 2,
        floorY,
        rows,
        width,
        blockH: options.blockHeight ?? 84,
        plankH: options.plankHeight ?? 44,
        pullRow,
        side,
        friction,
        blockSpriteId: options.blockSpriteId ?? 'block',
        plankSpriteId: options.plankSpriteId ?? 'plank',
        pulledName: options.pulledName ?? 'pulled-block',
        seed: options.seed ?? 3,
      });

      const pullAt = options.pullAt ?? 4;
      const pullFrames = Math.round(clamp(22 - friction * 26, 9, 22));
      const baseSpeed = 2.2 + friction * 8;
      const accel = 1.0 + friction * 5;
      const collapseY = floorY - totalHeight * 0.45;

      let pullTime: number | undefined;
      let released = false;
      let collapseTime: number | undefined;

      world.beforeStep((w, t) => {
        if (t >= pullAt && !released) {
          if (pullTime === undefined) {
            pullTime = t;
            w.wake();
            pulled.fixed = true;
            pulled.invMass = 0;
            pulled.invInertia = 0;
            pulled.group = 3;
          }
          const elapsed = t - pullTime;
          if (elapsed < pullFrames) {
            pulled.vx = side * (baseSpeed + elapsed * accel);
            pulled.vy = 0;
          } else {
            released = true;
            pulled.fixed = false;
            pulled.invMass = 1 / pulled.mass;
            pulled.invInertia = pullInertiaRatio / pulled.mass;
            pulled.vx = side * 26;
            pulled.group = 0;
          }
        }
        if (collapseTime === undefined && topBlock.y > collapseY) {
          collapseTime = t;
        }
      });

      stage.events.pull = () => pullTime;
      stage.events.collapse = () => collapseTime;
      stage.penalties.push(() => (collapseTime === undefined ? 5 : 0));
    },
  };
}
