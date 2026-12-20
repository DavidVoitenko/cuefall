import {
  clamp,
  rect,
  type Body,
  type Material,
  type MaterialName,
  type Rig,
  type RigContext,
  type SpriteRef,
  type Vec2,
  type World,
} from '../core';

export interface CounterweightOptions {
  /** Side of the heavier falling weight (defaults to `'right'`). */
  direction?: 'left' | 'right';
  lightX?: number;
  heavyX?: number;
  pulleyY?: number;
  wheelRadius?: number;
  floor?: number;
  lightWidth?: number;
  lightHeight?: number;
  heavyWidth?: number;
  heavyHeight?: number;
  lightMass?: number;
  heavyMass?: number;
  /** Starting Y centre of the suspended heavy body. */
  heavyStartY?: number;
  lightMaterial?: MaterialName | Material;
  heavyMaterial?: MaterialName | Material;
  lightName?: string;
  heavyName?: string;
  lightSprite?: SpriteRef;
  heavySprite?: SpriteRef;
  wheelSprite?: SpriteRef;
  ropeSprite?: SpriteRef;
  ropeWidth?: number;
  /** Release automatically at `releaseAt`, or wait for a collision on the heavy body. */
  autoRelease?: boolean;
  releaseAt?: number;
  /** Optional simulated frames after impact before the heavy weight lightens and reverses. */
  lightenAfter?: number;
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

function setBodyMass(body: Body, mass: number, inertiaRatio: number): void {
  body.fixed = false;
  body.mass = mass;
  body.invMass = 1 / mass;
  body.invInertia = inertiaRatio / mass;
}

function buildPulleyRopeNodes(
  lightIndex: number,
  heavyIndex: number,
  lightAnchor: Vec2,
  heavyAnchor: Vec2,
  lightX: number,
  heavyX: number,
  pulleyY: number,
  r: number,
): (Vec2 | { body: number; at: Vec2 })[] {
  const dir = heavyX >= lightX ? 1 : -1;
  return [
    { body: lightIndex, at: lightAnchor },
    [lightX, pulleyY],
    [lightX + dir * r * 0.3, pulleyY - r * 0.8],
    [lightX + dir * r, pulleyY - r],
    [heavyX - dir * r, pulleyY - r],
    [heavyX - dir * r * 0.3, pulleyY - r * 0.8],
    [heavyX, pulleyY],
    { body: heavyIndex, at: heavyAnchor },
  ];
}

/**
 * Two bodies linked over a double pulley: releasing the heavier weight drops it to the
 * floor while hoisting the lighter body upward.
 *
 * Cues: `release`, `impact` (and optional `lighten` to reverse the lift).
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: counterweight({ heavyMass: 2.8 }),
 *   cues: { release: 15, impact: 48 },
 *   duration: 90,
 * });
 * ```
 */
export function counterweight(options: CounterweightOptions = {}): Rig {
  return {
    name: 'counterweight',
    variants: () => [1.0, 0.56, 1.62, 0.31, 3.12, 0.16],
    build(stage, ctx, variant) {
      const { world } = stage;
      const floorY = options.floor ?? ctx.floor;
      const floor = ensureFloor(world, ctx, floorY);
      const dir = options.direction === 'left' ? -1 : 1;
      const lightX = options.lightX ?? (dir > 0 ? 640 : 1280);
      const heavyX = options.heavyX ?? (dir > 0 ? 1280 : 640);
      const pulleyY = options.pulleyY ?? 140;
      const r = options.wheelRadius ?? 56;
      const lightW = options.lightWidth ?? 180;
      const lightH = options.lightHeight ?? 180;
      const heavyW = options.heavyWidth ?? 220;
      const heavyH = options.heavyHeight ?? 220;
      const lightMass = options.lightMass ?? 1;
      const baseHeavyMass = Math.max(lightMass + 0.2, options.heavyMass ?? 2.6);
      const heavyMass = lightMass + (baseHeavyMass - lightMass) * variant;
      const wheelDir = heavyX >= lightX ? 1 : -1;

      const wheelSprite = options.wheelSprite ?? {
        id: 'pulley-wheel',
        width: r * 2,
        height: r * 2,
      };
      world.add({
        name: 'pulley-left',
        radius: r,
        x: lightX + wheelDir * r,
        y: pulleyY,
        fixed: true,
        ghost: true,
        sprite: wheelSprite,
      });
      world.add({
        name: 'pulley-right',
        radius: r,
        x: heavyX - wheelDir * r,
        y: pulleyY,
        fixed: true,
        ghost: true,
        sprite: wheelSprite,
      });

      const defaultHeavyY = Math.max(pulleyY + 80 + heavyH / 2, pulleyY + lightH + 60 - heavyH / 2);
      const heavyY = clamp(
        options.heavyStartY ?? defaultHeavyY,
        pulleyY + heavyH / 2 + 20,
        floorY - heavyH / 2 - 120,
      );

      const light = world.add({
        name: options.lightName ?? 'light',
        outline: rect(lightW, lightH),
        x: lightX,
        y: floorY - lightH / 2,
        mass: lightMass,
        sleeping: true,
        angularDamping: 0.05,
        material: options.lightMaterial ?? { friction: 0.55, bounce: 0.12, density: 1 },
        sprite: options.lightSprite ?? { id: 'light', width: lightW, height: lightH },
      });

      const heavy = world.add({
        name: options.heavyName ?? 'heavy',
        outline: rect(heavyW, heavyH),
        x: heavyX,
        y: heavyY,
        mass: 1,
        angularDamping: 0.06,
        material: options.heavyMaterial ?? { friction: 0.55, bounce: 0.04, density: 3 },
        sprite: options.heavySprite ?? { id: 'heavy', width: heavyW, height: heavyH },
      });
      // Capture unit-mass inertia ratio before latching the counterweight fixed.
      const heavyInertiaRatio = heavy.invInertia / heavy.invMass;
      heavy.fixed = true;
      heavy.invMass = 0;
      heavy.invInertia = 0;

      const lightAnchor: Vec2 = [0, -lightH / 2];
      const heavyAnchor: Vec2 = [0, -heavyH / 2];
      world.pulley(light, lightAnchor, heavy, heavyAnchor, [lightX, pulleyY], [heavyX, pulleyY]);
      stage.ropes.push({
        width: options.ropeWidth ?? 16,
        sprite: options.ropeSprite ?? { id: 'rope', width: options.ropeWidth ?? 16, height: 64 },
        nodes: buildPulleyRopeNodes(
          light.index,
          heavy.index,
          lightAnchor,
          heavyAnchor,
          lightX,
          heavyX,
          pulleyY,
          r,
        ),
      });

      const autoRelease = options.autoRelease ?? true;
      const releaseAt = options.releaseAt ?? 6;
      const impactFn = world.firstContact(heavy.name, floor.name);
      const lightenDelay =
        options.lightenAfter ??
        (ctx.cues.lighten !== undefined && ctx.cues.impact !== undefined
          ? Math.max(6, ctx.cues.lighten - ctx.cues.impact)
          : undefined);

      let releaseTime: number | undefined;
      let lightenTime: number | undefined;
      world.beforeStep((w, t) => {
        if (releaseTime === undefined) {
          const triggered = autoRelease
            ? t >= releaseAt
            : w.contacts.some(
                (c) =>
                  (c.a === heavy.name && c.b !== floor.name) ||
                  (c.b === heavy.name && c.a !== floor.name),
              );
          if (triggered) {
            releaseTime = t;
            setBodyMass(heavy, heavyMass, heavyInertiaRatio);
            w.wake(light);
          }
        }
        if (lightenDelay !== undefined && lightenTime === undefined) {
          const hit = impactFn();
          if (hit !== undefined && t >= hit + lightenDelay) {
            lightenTime = t;
            setBodyMass(heavy, lightMass * 0.34, heavyInertiaRatio);
            w.wake();
          }
        }
      });

      stage.events.release = () => releaseTime;
      stage.events.impact = impactFn;
      if (lightenDelay !== undefined) {
        stage.events.lighten = () => lightenTime;
      }
      stage.penalties.push(() => (impactFn() === undefined ? 5 : 0));
    },
  };
}
