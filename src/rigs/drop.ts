import {
  GRAVITY,
  MATERIALS,
  bodyOrigin,
  clamp,
  ellipse,
  hypot2,
  rect,
  seededRandom,
  shatter,
  type Body,
  type Material,
  type MaterialName,
  type Rig,
  type RigContext,
  type SpriteRef,
  type Vec2,
  type World,
} from '../core';

export interface ShatterOptions {
  /** Number of Voronoi shards (defaults to 16). */
  count?: number;
  /** Radial burst speed on shatter, in px/frame (defaults to 18). */
  burst?: number;
  seed?: number;
}

export interface DropOptions {
  x?: number;
  floor?: number;
  /** Landing surface Y used to measure `dropHeight` (defaults to `floor`). */
  surfaceY?: number;
  dropHeight?: number;
  width?: number;
  height?: number;
  /** Optional circular collider radius; when omitted a box or `outline` is used. */
  radius?: number;
  outline?: Vec2[];
  angle?: number;
  vx?: number;
  vy?: number;
  spin?: number;
  mass?: number;
  material?: MaterialName | Material;
  name?: string;
  /** Optional specific body name that fires `impact`; defaults to any first contact. */
  targetName?: string;
  sprite?: SpriteRef;
  spriteId?: string;
  /** Break into Voronoi shards on impact. */
  shatter?: boolean | ShatterOptions;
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

function resolveMaterial(mat: MaterialName | Material | undefined): Material {
  if (!mat) return MATERIALS.stone;
  return typeof mat === 'string' ? MATERIALS[mat] : mat;
}

function spawnShards(
  world: World,
  item: Body,
  outline: readonly Vec2[],
  sprite: SpriteRef,
  hitX: number,
  hitY: number,
  preVx: number,
  preVy: number,
  mat: Material,
  cfg: ShatterOptions,
): void {
  const [ox, oy] = bodyOrigin(item);
  const lx = clamp(
    (hitX - ox) * item.cos + (hitY - oy) * item.sin,
    -sprite.width * 0.46,
    sprite.width * 0.46,
  );
  const ly = clamp(
    -(hitX - ox) * item.sin + (hitY - oy) * item.cos,
    -sprite.height * 0.46,
    sprite.height * 0.46,
  );
  const count = Math.max(3, Math.round(cfg.count ?? 16));
  const burst = cfg.burst ?? 18;
  const seed = cfg.seed ?? 7;
  const span = Math.max(sprite.width, sprite.height) * 1.1;
  const shardMat: Material = { friction: mat.friction * 0.5, bounce: 0.14, density: mat.density };

  world.remove(item);
  const pieces = shatter(outline, [lx, ly], count, seed);
  for (let i = 0; i < pieces.length; i++) {
    const poly = pieces[i];
    const shard = world.add({
      name: `${item.name}-shard-${i}`,
      outline: poly,
      x: ox,
      y: oy,
      angle: item.angle,
      material: shardMat,
      sprite: { ...sprite, clip: poly },
    });
    const dx = shard.x - hitX;
    const dy = shard.y - hitY;
    const dist = hypot2(dx, dy) || 1;
    const falloff = Math.max(0.25, 1 - dist / span);
    shard.vx = preVx * 0.4 + (dx / dist) * burst * falloff;
    shard.vy =
      -Math.abs(preVy) * 0.25 * falloff + (dy / dist) * burst * 0.5 * falloff - 3 * falloff;
    shard.spin = (seededRandom(i, seed + 5) - 0.5) * 0.35 * falloff;
  }
}

/**
 * Drops a single object onto the floor (or another surface) so impact lands on the cue,
 * optionally shattering into gap-free Voronoi shards at the contact point.
 *
 * Cues: `impact`.
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: drop({ shatter: { count: 18, burst: 20 } }),
 *   cues: { impact: 32 },
 *   duration: 80,
 * });
 * ```
 */
export function drop(options: DropOptions = {}): Rig {
  return {
    name: 'drop',
    variants(ctx) {
      const floorY = options.floor ?? ctx.floor;
      const halfH = (options.height ?? (options.radius ? options.radius * 2 : 180)) / 2;
      const maxH = Math.max(180, Math.round(floorY - halfH - 40));
      const base = clamp(options.dropHeight ?? 420, 100, maxH);
      const list = [base];
      if (ctx.cues.impact !== undefined && ctx.cues.impact > 6) {
        const ideal = Math.round(0.5 * GRAVITY * ctx.cues.impact * ctx.cues.impact);
        list.push(clamp(ideal, 100, maxH));
      }
      list.push(clamp(220, 100, maxH), clamp(580, 100, maxH));
      return [...new Set(list)];
    },
    build(stage, ctx, dropHeight) {
      const { world } = stage;
      const floorY = options.floor ?? ctx.floor;
      ensureFloor(world, ctx, floorY);

      const width = options.width ?? (options.radius ? options.radius * 2 : 180);
      const height = options.height ?? (options.radius ? options.radius * 2 : 180);
      const halfH = options.radius ?? height / 2;
      const surfaceY = options.surfaceY ?? floorY;
      const itemName = options.name ?? 'dropped';
      const sprite: SpriteRef = options.sprite ?? {
        id: options.spriteId ?? itemName,
        width,
        height,
      };
      const baseOutline =
        options.outline ??
        (options.radius ? ellipse(options.radius, options.radius, 14) : rect(width, height));
      const mat = resolveMaterial(options.material);

      const item = world.add({
        name: itemName,
        ...(options.radius ? { radius: options.radius } : { outline: baseOutline }),
        x: options.x ?? ctx.width / 2,
        y: surfaceY - halfH - dropHeight,
        angle: options.angle ?? 0,
        vx: options.vx ?? 0,
        vy: options.vy ?? 0,
        spin: options.spin ?? 0,
        mass: options.mass,
        material: mat,
        sprite,
      });

      const targetName = options.targetName;
      const findImpact = () =>
        world.contacts.find((c) =>
          targetName
            ? (c.a === item.name && c.b === targetName) || (c.a === targetName && c.b === item.name)
            : c.a === item.name || c.b === item.name,
        );

      const shatterCfg: ShatterOptions | undefined =
        options.shatter === true ? {} : options.shatter || undefined;
      if (shatterCfg) {
        let broken = false;
        let prevVx = item.vx;
        let prevVy = item.vy;
        world.beforeStep((w) => {
          if (broken) return;
          const hit = findImpact();
          if (!hit) {
            prevVx = item.vx;
            prevVy = item.vy;
            return;
          }
          broken = true;
          spawnShards(w, item, baseOutline, sprite, hit.x, hit.y, prevVx, prevVy, mat, shatterCfg);
        });
      }

      stage.events.impact = () => findImpact()?.time;
      stage.penalties.push(() => (findImpact() === undefined ? 5 : 0));
    },
  };
}
