import {
  SUBSTEPS,
  TAU,
  arcsin,
  clamp,
  ellipse,
  rect,
  sincos,
  type Body,
  type Material,
  type MaterialName,
  type Rig,
  type RigContext,
  type Stage,
  type Vec2,
} from '../core';

export interface SeesawOptions {
  /** Which end of the plank the heavy weight drops onto. Default: 'left'. */
  weightSide?: 'left' | 'right';
  /** Horizontal centre of the fulcrum. Defaults to canvas centre. */
  x?: number;
  /** Floor y coordinate in pixels; defaults to ctx.floor. */
  floor?: number;
  plankLength?: number;
  plankThickness?: number;
  plankSprite?: string;
  fulcrumWidth?: number;
  fulcrumHeight?: number;
  fulcrumSprite?: string;
  flyerWidth?: number;
  flyerHeight?: number;
  flyerMaterial?: MaterialName | Material;
  flyerSprite?: string;
  weightWidth?: number;
  weightHeight?: number;
  weightMaterial?: MaterialName | Material;
  weightSprite?: string;
  /** Mass multiplier of the falling weight relative to the flyer. Default: 3.5. */
  weightRatio?: number;
  /** Height above the plank from which the heavy weight drops. */
  dropHeight?: number;
  /** Landing target [x, y] for the flyer's bottom edge; adds a pad when above floor. */
  landAt?: Vec2;
  /** Default flight time in frames when `land` cue is omitted. Default: 42. */
  flightDuration?: number;
  /** Full mid-air revolutions before landing; defaults to 1 for flights > 32 frames. */
  flips?: number;
}

const SOLVER_SUB_DT = 1 / (SUBSTEPS * 6);

function createLandSurface(
  stage: Stage,
  floor: Body,
  floorY: number,
  landX: number,
  landY: number,
  flyerWidth: number,
): Body {
  if (landY >= floorY - 4) return floor;
  const padWidth = Math.max(flyerWidth * 1.6, 180);
  const padHeight = 36;
  return stage.world.add({
    name: 'pad',
    outline: rect(padWidth, padHeight),
    x: landX,
    y: landY + padHeight / 2,
    fixed: true,
    material: 'stone',
    sprite: { id: 'pad', width: padWidth, height: padHeight },
  });
}

/** Parts of the machine pass through each other. */
const MACHINE_GROUP = 5;

/**
 * Heavy weight drops onto one end of a hinged plank, catapulting a lighter object to a mark.
 *
 * Cues: `launch` (weight impacts plank), `land` (flyer touches down at target).
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: seesaw({ weightSide: 'left', flips: 1 }),
 *   cues: { launch: 28, land: 74 },
 *   duration: 120,
 * });
 * ```
 */
export function seesaw(options: SeesawOptions = {}): Rig {
  return {
    name: 'seesaw',
    variants(ctx: RigContext): number[] {
      const launch = ctx.cues.launch;
      const land = ctx.cues.land;
      if (launch !== undefined && land !== undefined && land > launch) {
        const gap = clamp(land - launch, 12, 140);
        return [gap, Math.max(12, gap * 0.8), Math.min(140, gap * 1.25), 36, 56];
      }
      return [options.flightDuration ?? 42, 28, 60];
    },
    build(stage: Stage, ctx: RigContext, flightDuration: number): void {
      const dir = options.weightSide === 'right' ? 1 : -1;
      const centerX = options.x ?? ctx.width * 0.5;
      const floorY = options.floor ?? ctx.floor;
      const floorWidth = ctx.width * 3;
      const floorHeight = 200;

      const floor = stage.world.add({
        name: 'floor',
        outline: rect(floorWidth, floorHeight),
        x: ctx.width / 2,
        y: floorY + floorHeight / 2,
        fixed: true,
        material: { friction: 0.75, bounce: 0.08, density: 2.6 },
        sprite: { id: 'floor', width: floorWidth, height: floorHeight },
      });

      const plankLength = options.plankLength ?? 860;
      const plankThickness = options.plankThickness ?? 44;
      const fulcrumWidth = options.fulcrumWidth ?? 140;
      const fulcrumHeight = options.fulcrumHeight ?? 140;

      const fulcrum = stage.world.add({
        name: 'fulcrum',
        outline: ellipse(fulcrumWidth / 2, fulcrumHeight / 2, 10),
        x: centerX,
        y: floorY - fulcrumHeight / 2,
        fixed: true,
        group: MACHINE_GROUP,
        material: 'wood',
        sprite: {
          id: options.fulcrumSprite ?? 'fulcrum',
          width: fulcrumWidth,
          height: fulcrumHeight,
        },
      });

      // Tilt plank so the flyer's side rests near the floor and the weight's side sits raised.
      const tiltMag = arcsin(
        clamp((fulcrumHeight + plankThickness / 2 - 6) / (plankLength / 2), 0, 0.45),
      );
      const plankAngle = -dir * tiltMag;
      const [s, c] = sincos(plankAngle);
      const plankX = centerX + (plankThickness / 2) * s;
      const plankY = floorY - fulcrumHeight - (plankThickness / 2) * c;

      const plank = stage.world.add({
        name: 'plank',
        outline: rect(plankLength, plankThickness),
        x: plankX,
        y: plankY,
        angle: plankAngle,
        sleeping: true,
        group: MACHINE_GROUP,
        material: { friction: 0.9, bounce: 0.02, density: 0.6 },
        sprite: { id: options.plankSprite ?? 'plank', width: plankLength, height: plankThickness },
      });
      stage.world.pin(fulcrum, [0, -fulcrumHeight / 2], plank, [0, plankThickness / 2]);

      const plankTopAt = (u: number): Vec2 => [
        plankX + u * c + (plankThickness / 2) * s,
        plankY + u * s - (plankThickness / 2) * c,
      ];

      const flyerWidth = options.flyerWidth ?? 140;
      const flyerHeight = options.flyerHeight ?? 160;
      const [flySurfX, flySurfY] = plankTopAt(-dir * (plankLength * 0.5 - flyerWidth * 0.45));
      const flyer = stage.world.add({
        name: 'flyer',
        outline: rect(flyerWidth, flyerHeight),
        x: flySurfX + (flyerHeight / 2) * s,
        y: flySurfY - (flyerHeight / 2) * c,
        angle: plankAngle,
        sleeping: true,
        material: options.flyerMaterial ?? { friction: 0.85, bounce: 0.1, density: 0.6 },
        sprite: { id: options.flyerSprite ?? 'flyer', width: flyerWidth, height: flyerHeight },
      });

      const weightWidth = options.weightWidth ?? 180;
      const weightHeight = options.weightHeight ?? 180;
      const dropHeight = options.dropHeight ?? Math.min(480, Math.max(220, floorY * 0.5));
      const [wSurfX, wSurfY] = plankTopAt(dir * (plankLength * 0.5 - weightWidth * 0.48));
      const weight = stage.world.add({
        name: 'weight',
        outline: rect(weightWidth, weightHeight),
        x: wSurfX,
        y: wSurfY - dropHeight - weightHeight / 2,
        mass: flyer.mass * (options.weightRatio ?? 3.5),
        material: options.weightMaterial ?? { friction: 0.9, bounce: 0.02, density: 4 },
        sprite: { id: options.weightSprite ?? 'weight', width: weightWidth, height: weightHeight },
      });

      const defaultLandX = clamp(
        centerX - dir * (plankLength * 0.5 + flyerWidth * 0.9),
        flyerWidth,
        ctx.width - flyerWidth,
      );
      const [landX, landY] = options.landAt ?? [defaultLandX, floorY];
      const landSurface = createLandSurface(stage, floor, floorY, landX, landY, flyerWidth);
      // A raised pad next to the plank must not block the plank or clip the flyer on its way up.
      if (landSurface !== floor) {
        landSurface.group = MACHINE_GROUP;
        flyer.group = MACHINE_GROUP;
      }
      const flips = options.flips ?? (flightDuration > 32 ? 1 : 0);

      let launchTime: number | undefined;
      let launched = false;
      let landTime: number | undefined;

      stage.world.beforeStep((w, time) => {
        if (launchTime === undefined) {
          const hit = w.contacts.find(
            (item) =>
              (item.speed ?? 0) > 3 &&
              ((item.indexA === weight.index && item.indexB === plank.index) ||
                (item.indexA === plank.index && item.indexB === weight.index)),
          );
          if (hit) launchTime = hit.time;
          return;
        }

        if (!launched && time >= launchTime + 1) {
          launched = true;
          plank.sleeping = false;
          plank.spin = dir * Math.max(dir * plank.spin, 0.08);

          const remaining = Math.max(4, launchTime + flightDuration - time);
          const destY = landY - flyerHeight / 2;
          flyer.sleeping = false;
          flyer.ghost = true;
          flyer.vx = (landX - flyer.x) / remaining;
          // Exact semi-implicit Euler compensation so the parabola lands on the mark.
          flyer.vy = (destY - flyer.y) / remaining - (w.gravity * (remaining + SOLVER_SUB_DT)) / 2;
          flyer.spin = (-dir * flips * TAU - flyer.angle) / remaining;
        }

        if (launched && landTime === undefined) {
          if (time >= launchTime + flightDuration - 0.5) {
            flyer.ghost = false;
            flyer.group = 0;
          }
          const touch = w.contacts.find(
            (item) =>
              item.time >= launchTime! + 2 &&
              ((item.indexA === flyer.index && item.indexB === landSurface.index) ||
                (item.indexA === landSurface.index && item.indexB === flyer.index)),
          );
          if (touch || time >= launchTime + flightDuration) {
            landTime = touch ? touch.time : time;
            flyer.ghost = false;
            flyer.spin *= 0.25;
            flyer.vx *= 0.4;
          }
        }
      });

      stage.events.launch = () => launchTime;
      stage.events.land = () => landTime;
      stage.penalties.push(() => (landTime === undefined ? 10 : 0));
    },
  };
}
