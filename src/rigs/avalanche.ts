import {
  MATERIALS,
  clamp,
  ellipse,
  lerp,
  rect,
  seededRandom,
  type Body,
  type Material,
  type MaterialName,
  type Rig,
  type RigContext,
  type Stage,
  type Vec2,
} from '../core';

export interface AvalancheObstacle {
  x?: number;
  width?: number;
  height?: number;
  outline?: Vec2[];
  material?: MaterialName | Material;
  spriteId?: string;
}

export interface AvalancheOptions {
  /** Total falling coins including the herald coin. Default: 120. */
  count?: number;
  /** Base coin diameter in pixels. Default: 72. */
  coinWidth?: number;
  /** Sprite id(s) cycled across coins. Default: ['coin']. */
  coinSprites?: string | string[];
  coinMaterial?: MaterialName | Material;
  /** Horizontal centre of the pour. Defaults to obstacle x or canvas centre. */
  x?: number;
  /** Horizontal spread width of the pour in pixels. Default: 440. */
  spread?: number;
  /** Spawn y coordinate above the frame. Default: -60. */
  spawnY?: number;
  /** Downward entry speed in pixels per frame. Default: 16. */
  initialSpeed?: number;
  /** Floor y coordinate in pixels; defaults to ctx.floor. */
  floor?: number;
  /** Central obstacle on the middle depth layer; pass null for a bare floor heap. */
  obstacle?: AvalancheObstacle | null;
  /** Deterministic seed for coin sizes, angles, and spread. Default: 11. */
  seed?: number;
}

interface CoinSpec {
  index: number;
  spawnTime: number;
  x: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  width: number;
  height: number;
  layer: number;
  spriteId: string;
}

const LAYER_CYCLE = [2, 3, 1, 3, 2, 3, 1] as const;
const TILTS = [0.34, 0.48, 0.65, 0.88] as const;
const LAYER_FLOOR_OFFSETS = [-26, 0, 36] as const;
const LAYER_FLOOR_NAMES = ['floor-back', 'floor-mid', 'floor-front'] as const;

function resolveMaterial(mat: MaterialName | Material): Material {
  return typeof mat === 'string' ? MATERIALS[mat] : mat;
}

function buildWaveSchedule(
  count: number,
  variantSpan: number,
  centerX: number,
  spread: number,
  coinWidth: number,
  initialSpeed: number,
  sprites: readonly string[],
  seed: number,
): CoinSpec[] {
  // Keep wave coins at least 2 frames behind the herald coin so `first` always lands alone.
  const delay = clamp(variantSpan * 0.24, 2, 36);
  const pourDuration = Math.max(8, (variantSpan - delay) / 0.58);
  const waveCount = count - 1;
  const specs: CoinSpec[] = [];

  for (let i = 1; i < count; i++) {
    const frac = (i - 1) / Math.max(1, waveCount);
    const earlyWave = i <= 4;
    const layer = earlyWave ? 2 : LAYER_CYCLE[i % LAYER_CYCLE.length];
    const u = (seededRandom(i, seed + 6) + seededRandom(i, seed + 7) - 1) * (earlyWave ? 0.28 : 1);
    const spawnTime = earlyWave
      ? delay + (i - 1) * 0.5
      : delay + frac * pourDuration * (layer === 3 ? 1.1 : 1);
    const width = coinWidth * lerp(0.88, 1.12, seededRandom(i, seed + 1));
    const tiltPick = Math.floor(seededRandom(i, seed + 2) * TILTS.length);
    const tilt = TILTS[Math.min(TILTS.length - 1, tiltPick)];
    const height = width * tilt + width * 0.08;

    specs.push({
      index: i,
      spawnTime,
      x: centerX + u * spread * 0.5,
      vx: u * 6.5,
      vy: initialSpeed * lerp(0.9, 1.15, seededRandom(i, seed + 8)),
      angle: (seededRandom(i, seed + 3) - 0.5) * 1.2,
      spin: (seededRandom(i, seed + 4) - 0.5) * 0.35,
      width,
      height,
      layer,
      spriteId: sprites[i % sprites.length],
    });
  }

  specs.sort((a, b) => a.spawnTime - b.spawnTime || a.index - b.index);
  return specs;
}

/**
 * Over a hundred coins pour around a central obstacle across three depth layers.
 *
 * Cues: `first` (herald coin impact), `buried` (main pile buries the obstacle).
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: avalanche({ count: 120 }),
 *   cues: { first: 20, buried: 65 },
 *   duration: 130,
 * });
 * ```
 */
export function avalanche(options: AvalancheOptions = {}): Rig {
  return {
    name: 'avalanche',
    variants(ctx: RigContext): number[] {
      const first = ctx.cues.first;
      const buried = ctx.cues.buried;
      if (first !== undefined && buried !== undefined && buried > first) {
        const gap = clamp(buried - first, 8, 160);
        return [gap, Math.max(8, gap * 0.78), Math.min(160, gap * 1.28), 30, 55, 85];
      }
      return [45, 25, 70];
    },
    build(stage: Stage, ctx: RigContext, variantSpan: number): void {
      const count = Math.max(10, Math.round(options.count ?? 120));
      const coinWidth = options.coinWidth ?? 72;
      const spread = options.spread ?? 440;
      const initialSpeed = options.initialSpeed ?? 16;
      const spawnY = options.spawnY ?? -60;
      const floorY = options.floor ?? ctx.floor;
      const seed = options.seed ?? 11;
      const rawSprites = options.coinSprites ?? ['coin'];
      const sprites =
        Array.isArray(rawSprites) && rawSprites.length > 0 ? rawSprites : [String(rawSprites)];

      const floorWidth = ctx.width * 3;
      const floorHeight = 200;
      for (let i = 0; i < 3; i++) {
        stage.world.add({
          name: LAYER_FLOOR_NAMES[i],
          outline: rect(floorWidth, floorHeight),
          x: ctx.width / 2,
          y: floorY + LAYER_FLOOR_OFFSETS[i] + floorHeight / 2,
          fixed: true,
          layer: i + 1,
          material: { friction: 0.75, bounce: 0.1, density: 2.6 },
          sprite: { id: LAYER_FLOOR_NAMES[i], width: floorWidth, height: floorHeight },
        });
      }

      const hasObstacle = options.obstacle !== null;
      const obs = options.obstacle ?? {};
      const obsWidth = obs.width ?? 220;
      const obsHeight = obs.height ?? 260;
      const centerX = options.x ?? obs.x ?? ctx.width * 0.5;
      const obstacleTopY = hasObstacle ? floorY - obsHeight : floorY;

      if (hasObstacle) {
        stage.world.add({
          name: 'obstacle',
          outline: obs.outline ?? rect(obsWidth, obsHeight),
          x: obs.x ?? centerX,
          y: floorY - obsHeight / 2,
          fixed: true,
          layer: 2,
          material: obs.material ?? { friction: 0.5, bounce: 0.22, density: 2.6 },
          sprite: { id: obs.spriteId ?? 'obstacle', width: obsWidth, height: obsHeight },
        });
      }

      const baseCoinMat = resolveMaterial(options.coinMaterial ?? 'metal');
      const coinMaterial: Material = {
        friction: Math.min(0.95, baseCoinMat.friction * 1.25),
        bounce: baseCoinMat.bounce,
        density: baseCoinMat.density,
      };

      const firstHeight = coinWidth * 0.6;
      stage.world.add({
        name: 'first-coin',
        outline: ellipse(coinWidth / 2, firstHeight / 2, 10),
        x: hasObstacle ? (obs.x ?? centerX) + obsWidth * 0.04 : centerX,
        y: spawnY,
        vy: initialSpeed,
        layer: 2,
        angularDamping: 0.02,
        material: coinMaterial,
        sprite: { id: sprites[0], width: coinWidth, height: firstHeight },
      });

      const schedule = buildWaveSchedule(
        count,
        variantSpan,
        centerX,
        spread,
        coinWidth,
        initialSpeed,
        sprites,
        seed,
      );

      const firstTarget = hasObstacle ? 'obstacle' : 'floor-mid';
      const firstEvent = stage.world.firstContact('first-coin', firstTarget);
      const buriedTarget = Math.max(1, Math.min(count - 1, Math.round((count - 1) * 0.55)));
      const waveBodies: Body[] = [];
      const waveIndexSet = new Set<number>();
      const landedIds = new Set<number>();
      let nextSpawn = 0;
      let contactCursor = 0;
      let buriedTime: number | undefined;

      stage.world.beforeStep((w, time) => {
        while (nextSpawn < schedule.length && schedule[nextSpawn].spawnTime <= time) {
          const spec = schedule[nextSpawn++];
          const coin = w.add({
            name: `coin-${spec.index}`,
            outline: ellipse(spec.width / 2, spec.height / 2, 10),
            x: spec.x,
            y: spawnY,
            vx: spec.vx,
            vy: spec.vy,
            angle: spec.angle,
            spin: spec.spin,
            layer: spec.layer,
            angularDamping: 0.02,
            material: coinMaterial,
            sprite: { id: spec.spriteId, width: spec.width, height: spec.height },
          });
          waveBodies.push(coin);
          waveIndexSet.add(coin.index);
        }

        while (contactCursor < w.contacts.length) {
          const c = w.contacts[contactCursor++];
          if (c.indexA !== undefined && waveIndexSet.has(c.indexA)) landedIds.add(c.indexA);
          if (c.indexB !== undefined && waveIndexSet.has(c.indexB)) landedIds.add(c.indexB);
        }

        if (buriedTime === undefined) {
          for (let i = 0; i < waveBodies.length; i++) {
            const b = waveBodies[i];
            if (landedIds.has(b.index)) continue;
            if (b.y >= obstacleTopY && (b.vy < 10 || b.y >= floorY - coinWidth)) {
              landedIds.add(b.index);
            }
          }
          const firstHit = firstEvent();
          if (firstHit !== undefined && time > firstHit && landedIds.size >= buriedTarget) {
            buriedTime = time;
          }
        }
      });

      stage.events.first = firstEvent;
      stage.events.buried = () => buriedTime;
      stage.penalties.push(() => (buriedTime === undefined ? 10 : 0));
    },
  };
}
