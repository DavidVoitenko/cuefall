import {
  MATERIALS,
  PI,
  bodyOrigin,
  clamp,
  hypot2,
  rect,
  seededRandom,
  shatter,
  sincos,
  type Body,
  type Material,
  type MaterialName,
  type Rig,
  type RigContext,
  type Stage,
  type Vec2,
} from '../core';

export interface WreckingBallOptions {
  /** Side the ball swings in from. Default: 'left'. */
  side?: 'left' | 'right';
  /** Floor y coordinate in pixels; defaults to ctx.floor. */
  floor?: number;
  /** Horizontal centre of the target slab. */
  slabX?: number;
  slabWidth?: number;
  slabHeight?: number;
  slabMaterial?: MaterialName | Material;
  slabSprite?: string;
  /** Target Voronoi shard count on impact. Default: 32. */
  shards?: number;
  /** Deterministic seed for fracture pattern and shard spin. Default: 7. */
  seed?: number;
  ballRadius?: number;
  ballMass?: number;
  ballMaterial?: MaterialName | Material;
  ballSprite?: string;
  chainLength?: number;
  chainWidth?: number;
  chainSprite?: string;
  /** Vertical hit point as fraction of slab height from the floor (0..1). Default: 0.55. */
  impactHeight?: number;
}

interface ShatterConfig {
  slab: Body;
  slabOutline: Vec2[];
  slabWidth: number;
  slabHeight: number;
  slabSprite: string;
  shardMaterial: Material;
  shardCount: number;
  seed: number;
  dir: number;
}

function resolveMaterial(mat: MaterialName | Material): Material {
  return typeof mat === 'string' ? MATERIALS[mat] : mat;
}

function spawnShards(stage: Stage, cfg: ShatterConfig, impactX: number, impactY: number): void {
  const { slab, slabOutline, slabWidth, slabHeight, slabSprite, shardMaterial } = cfg;
  const [originX, originY] = bodyOrigin(slab);
  const localX = clamp(
    (impactX - originX) * slab.cos + (impactY - originY) * slab.sin,
    -slabWidth * 0.46,
    slabWidth * 0.46,
  );
  const localY = clamp(
    -(impactX - originX) * slab.sin + (impactY - originY) * slab.cos,
    -slabHeight * 0.46,
    slabHeight * 0.46,
  );

  stage.world.remove(slab);
  const pieces = shatter(slabOutline, [localX, localY], cfg.shardCount, cfg.seed);
  const reach = Math.max(slabWidth, slabHeight) * 1.05;

  for (let i = 0; i < pieces.length; i++) {
    const poly = pieces[i];
    const shard = stage.world.add({
      name: `shard-${i}`,
      outline: poly,
      x: originX,
      y: originY,
      angle: slab.angle,
      material: shardMaterial,
      sprite: { id: slabSprite, width: slabWidth, height: slabHeight, clip: poly },
    });
    const dx = shard.x - impactX;
    const dy = shard.y - impactY;
    const dist = hypot2(dx, dy) || 1;
    const falloff = Math.max(0.2, 1 - dist / reach);
    shard.vx = slab.vx + cfg.dir * 28 * falloff * falloff + (dx / dist) * 22 * falloff;
    shard.vy = slab.vy - 12 * falloff * falloff + (dy / dist) * 22 * falloff - 3 * falloff;
    shard.spin = (seededRandom(i, cfg.seed + 5) - 0.5) * 0.3 * falloff;
  }
}

/**
 * Heavy ball on a chain swings into a standing slab and shatters it into Voronoi shards.
 *
 * Cues: `hit`.
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: wreckingBall({ side: 'left', shards: 36 }),
 *   cues: { hit: 42 },
 *   duration: 120,
 * });
 * ```
 */
export function wreckingBall(options: WreckingBallOptions = {}): Rig {
  return {
    name: 'wrecking-ball',
    variants: () => [66, 74, 58, 82, 48],
    build(stage: Stage, ctx: RigContext, releaseDeg: number): void {
      const dir = options.side === 'right' ? -1 : 1;
      const floorY = options.floor ?? ctx.floor;
      const floorWidth = ctx.width * 3;
      const floorHeight = 200;

      stage.world.add({
        name: 'floor',
        outline: rect(floorWidth, floorHeight),
        x: ctx.width / 2,
        y: floorY + floorHeight / 2,
        fixed: true,
        material: { friction: 0.7, bounce: 0.1, density: 2.6 },
        sprite: { id: 'floor', width: floorWidth, height: floorHeight },
      });

      const slabWidth = options.slabWidth ?? 260;
      const slabHeight = options.slabHeight ?? 400;
      const slabX = options.slabX ?? (dir > 0 ? ctx.width * 0.62 : ctx.width * 0.38);
      const slabSprite = options.slabSprite ?? 'slab';
      const slabOutline = rect(slabWidth, slabHeight);
      const baseSlabMat = resolveMaterial(options.slabMaterial ?? 'stone');

      const slab = stage.world.add({
        name: 'slab',
        outline: slabOutline,
        x: slabX,
        y: floorY - slabHeight / 2,
        sleeping: true,
        material: baseSlabMat,
        sprite: { id: slabSprite, width: slabWidth, height: slabHeight },
      });

      const ballRadius = options.ballRadius ?? 110;
      const chainLength = options.chainLength ?? 780;
      const chainWidth = options.chainWidth ?? 32;
      const chainSprite = options.chainSprite ?? 'chain';
      const impactFraction = clamp(options.impactHeight ?? 0.55, 0.2, 0.85);
      const impactY = clamp(
        floorY - slabHeight * impactFraction,
        floorY - slabHeight + 16,
        floorY - ballRadius - 12,
      );

      // Offset pivot slightly behind the front face so the ball strikes near peak horizontal speed.
      const pivotX = slabX - dir * (slabWidth / 2 + ballRadius * 0.45);
      const pivotY = impactY - ballRadius - chainLength;
      const anchor = stage.world.add({
        name: 'anchor',
        outline: rect(24, 24),
        x: pivotX,
        y: pivotY,
        fixed: true,
        group: 9,
        material: 'metal',
        sprite: { id: 'anchor', width: 24, height: 24 },
      });

      const rad = (releaseDeg * PI) / 180;
      const [s, c] = sincos(rad);
      const effectiveLength = chainLength + ballRadius;
      const ball = stage.world.add({
        name: 'ball',
        radius: ballRadius,
        x: pivotX - dir * effectiveLength * s,
        y: pivotY + effectiveLength * c,
        angle: dir * rad,
        mass: options.ballMass ?? 90,
        material: options.ballMaterial ?? 'metal',
        sprite: {
          id: options.ballSprite ?? 'wrecking-ball',
          width: ballRadius * 2,
          height: ballRadius * 2,
        },
      });

      stage.world.rope(anchor, [0, 0], ball, [0, -ballRadius], chainLength);
      stage.ropes.push({
        width: chainWidth,
        sprite: { id: chainSprite, width: chainWidth, height: chainWidth },
        nodes: [[pivotX, pivotY], { body: ball.index, at: [0, -ballRadius] }],
      });

      const shardCfg: ShatterConfig = {
        slab,
        slabOutline,
        slabWidth,
        slabHeight,
        slabSprite,
        shardMaterial: {
          friction: baseSlabMat.friction * 0.45,
          bounce: 0.12,
          density: baseSlabMat.density,
        },
        shardCount: Math.max(4, Math.round(options.shards ?? 32)),
        seed: options.seed ?? 7,
        dir,
      };

      let shattered = false;
      let prevVx = 0;
      let prevVy = 0;
      stage.world.beforeStep((w) => {
        if (shattered) return;
        const contact = w.contacts.find(
          (item) =>
            (item.indexA === ball.index && item.indexB === slab.index) ||
            (item.indexA === slab.index && item.indexB === ball.index),
        );
        if (!contact) {
          prevVx = ball.vx;
          prevVy = ball.vy;
          return;
        }
        shattered = true;
        // Carry most of the ball's pre-impact momentum through the crumbling slab.
        ball.vx = prevVx * 0.8;
        ball.vy = prevVy * 0.8;
        spawnShards(stage, shardCfg, contact.x, contact.y);
      });

      const hitEvent = stage.world.firstContact('ball', 'slab');
      stage.events.hit = hitEvent;
      if (ctx.cues.hit !== undefined) {
        const target = ctx.cues.hit;
        stage.penalties.push(() => {
          const t = hitEvent();
          return t === undefined ? 10 : Math.abs(t - target) * 0.004;
        });
      }
    },
  };
}
