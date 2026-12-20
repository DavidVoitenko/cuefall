import { GRAVITY, PI, rect, sincos, type Body, type Rig, type SpriteRef } from '../core';

export interface CradleOptions {
  /** Number of suspended balls (minimum 2, defaults to 5). */
  count?: number;
  x?: number;
  /** Resting centre Y of the balls (defaults to `ctx.floor - 300`). */
  y?: number;
  ballSize?: number;
  stringLength?: number;
  /** Initial lift angle of the striking ball, in degrees (defaults to 40). */
  releaseAngle?: number;
  /** Direction of the first strike (`'right'` lifts the leftmost ball). */
  direction?: 'left' | 'right';
  /** Velocity retained on each clack (defaults to 0.97). */
  damping?: number;
  ballSpriteIds?: string[];
  barSprite?: SpriteRef;
  stringSprite?: SpriteRef;
  stringWidth?: number;
  holdFrames?: number;
}

interface CradleBall {
  body: Body;
  pivotX: number;
}

function positionBalls(
  balls: readonly CradleBall[],
  u: number,
  dir: number,
  pivotY: number,
  length: number,
): void {
  const last = balls.length - 1;
  for (let i = 0; i < balls.length; i++) {
    const a = i === 0 ? Math.max(0, u) : i === last ? Math.min(0, u) : u * 0.012;
    const [s, c] = sincos(-dir * a);
    const { body, pivotX } = balls[i];
    body.x = pivotX + s * length;
    body.y = pivotY + c * length;
    body.angle = dir * a;
    body.sin = -s;
    body.cos = c;
  }
}

/**
 * Newton's cradle: pulling and releasing one outer ball sends an instantaneous clack
 * through the stationary middle balls, launching the opposite end ball outward.
 *
 * Cues: `hit` (first clack) and optional `rebound` (return clack).
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: cradle({ count: 5, releaseAngle: 40 }),
 *   cues: { hit: 28 },
 *   duration: 90,
 * });
 * ```
 */
export function cradle(options: CradleOptions = {}): Rig {
  return {
    name: 'cradle',
    variants: () => [1.0, 0.72, 1.35, 0.52, 1.7],
    build(stage, ctx, lengthScale) {
      const { world } = stage;
      const count = Math.max(2, Math.round(options.count ?? 5));
      const centerX = options.x ?? ctx.width / 2;
      const restY = options.y ?? Math.round(ctx.floor - 300);
      const ballSize = options.ballSize ?? 140;
      const radius = ballSize / 2;
      const length = (options.stringLength ?? 460) * lengthScale;
      const pivotY = restY - length;
      const dir = options.direction === 'left' ? -1 : 1;
      const damping = options.damping ?? 0.97;
      const holdFrames = options.holdFrames ?? 4;
      const spriteIds = options.ballSpriteIds ?? ['cradle-ball'];

      const barWidth = count * ballSize + 80;
      world.add({
        name: 'cradle-bar',
        outline: rect(barWidth, 24),
        x: centerX,
        y: pivotY - 12,
        fixed: true,
        ghost: true,
        sprite: options.barSprite ?? { id: 'cradle-bar', width: barWidth, height: 24 },
      });

      const stringWidth = options.stringWidth ?? 6;
      const stringSprite = options.stringSprite ?? {
        id: 'cradle-string',
        width: stringWidth,
        height: 64,
      };
      const balls: CradleBall[] = [];
      for (let i = 0; i < count; i++) {
        const pivotX = centerX + dir * (i - (count - 1) / 2) * ballSize;
        const body = world.add({
          name: `ball-${i}`,
          radius,
          x: pivotX,
          y: restY,
          fixed: true,
          ghost: true,
          sprite: { id: spriteIds[i % spriteIds.length], width: ballSize, height: ballSize },
        });
        balls.push({ body, pivotX });
        stage.ropes.push({
          width: stringWidth,
          sprite: stringSprite,
          nodes: [[pivotX, pivotY], { body: body.index, at: [0, -radius] }],
        });
      }

      // Single pendulum phase drives the outer ball on its active side for crisp 1-in-1-out transfer.
      let u = ((options.releaseAngle ?? 40) * PI) / 180;
      let v = 0;
      let firstHitTime: number | undefined;
      let reboundTime: number | undefined;
      positionBalls(balls, u, dir, pivotY, length);

      world.beforeStep((w, t) => {
        if (t < holdFrames) return;
        for (let k = 0; k < 4; k++) {
          v -= (GRAVITY / length) * sincos(u)[0] * 0.125;
          v *= 0.9996;
          const prev = u;
          u += v * 0.125;
          if (prev > 0 && u <= 0) {
            v *= damping;
            const hitTime = t + (k + 1) * 0.125;
            if (firstHitTime === undefined) firstHitTime = hitTime;
            w.contacts.push({
              time: hitTime,
              a: balls[0].body.name,
              b: balls[1].body.name,
              x: balls[1].pivotX - dir * radius,
              y: restY,
              impulse: Math.abs(v) * 40,
              indexA: balls[0].body.index,
              indexB: balls[1].body.index,
              speed: Math.abs(v) * length,
            });
          } else if (prev < 0 && u >= 0) {
            v *= damping;
            const hitTime = t + (k + 1) * 0.125;
            if (reboundTime === undefined) reboundTime = hitTime;
            w.contacts.push({
              time: hitTime,
              a: balls[count - 1].body.name,
              b: balls[count - 2].body.name,
              x: balls[count - 2].pivotX + dir * radius,
              y: restY,
              impulse: Math.abs(v) * 40,
              indexA: balls[count - 1].body.index,
              indexB: balls[count - 2].body.index,
              speed: Math.abs(v) * length,
            });
          }
        }
        positionBalls(balls, u, dir, pivotY, length);
      });

      stage.events.hit = () => firstHitTime;
      stage.events.rebound = () => reboundTime;
      stage.penalties.push(() => (firstHitTime === undefined ? 5 : 0));
    },
  };
}
