import {
  GRAVITY,
  MATERIALS,
  arcsin,
  hypot2,
  powInt,
  rect,
  type Body,
  type Material,
  type MaterialName,
  type Rig,
  type RigContext,
  type Stage,
} from '../core';

export interface DominoItem {
  spriteId: string;
  width: number;
  height: number;
  material?: MaterialName | Material;
}

export interface DominoesOptions {
  /** Ordered items in the row. Defaults to seven varied pieces growing in size. */
  items?: readonly DominoItem[];
  /** Direction the chain falls. Default: 'right'. */
  direction?: 'right' | 'left';
  /** Clear spacing between consecutive items; defaults to ~32% of each item's height. */
  gap?: number;
  /** Starting x of the leading edge; centres the row inside the canvas when omitted. */
  startX?: number;
  /** Floor y coordinate in pixels; defaults to ctx.floor. */
  floor?: number;
}

interface PlacedSpec {
  width: number;
  height: number;
  x: number;
  material: Material;
  spriteId: string;
  critSpin: number;
  tipAngle: number;
}

const DEFAULT_ITEMS: readonly DominoItem[] = [
  { spriteId: 'domino-book', width: 52, height: 220, material: 'paper' },
  { spriteId: 'domino-box', width: 68, height: 250, material: 'cardboard' },
  { spriteId: 'domino-bottle', width: 56, height: 270, material: 'glass' },
  { spriteId: 'domino-crate', width: 78, height: 290, material: 'wood' },
  { spriteId: 'domino-frame', width: 60, height: 310, material: 'wood' },
  { spriteId: 'domino-stone', width: 82, height: 330, material: 'stone' },
  { spriteId: 'domino-safe', width: 88, height: 350, material: 'metal' },
];

function resolveMaterial(mat: MaterialName | Material | undefined): Material {
  const base = !mat ? MATERIALS.wood : typeof mat === 'string' ? MATERIALS[mat] : mat;
  return { friction: base.friction, bounce: Math.min(base.bounce, 0.06), density: base.density };
}

function layoutDominoes(
  items: readonly DominoItem[],
  ctx: RigContext,
  dir: number,
  options: DominoesOptions,
): PlacedSpec[] {
  const margin = Math.max(40, ctx.width * 0.04);
  const rawGaps = items.map((item) => options.gap ?? Math.max(24, item.height * 0.32));
  let rawSpan = 0;
  for (let i = 0; i < items.length; i++) {
    rawSpan += items[i].width + (i < items.length - 1 ? rawGaps[i] : items[i].height);
  }
  const available = Math.max(200, ctx.width - margin * 2);
  const scale = rawSpan > available ? available / rawSpan : 1;
  const totalSpan = rawSpan * scale;

  let cursor =
    options.startX ??
    (dir > 0 ? (ctx.width - totalSpan) / 2 : ctx.width - (ctx.width - totalSpan) / 2);

  const specs: PlacedSpec[] = [];
  for (let i = 0; i < items.length; i++) {
    const width = items[i].width * scale;
    const height = items[i].height * scale;
    const gap = rawGaps[i] * scale;
    const x = cursor + dir * (width / 2);
    const diag = hypot2(width, height);
    // Minimum angular speed around the bottom corner needed to lift the COM past dead centre.
    const critSpin = Math.sqrt((3 * GRAVITY * (diag - height)) / (diag * diag));
    const tipAngle = arcsin(width / diag);

    specs.push({
      width,
      height,
      x,
      material: resolveMaterial(items[i].material),
      spriteId: items[i].spriteId,
      critSpin,
      tipAngle,
    });
    cursor += dir * (width + gap);
  }
  return specs;
}

/**
 * Row of varied items toppling in sequence; each item tips the next until the last hits the floor.
 *
 * Cues: `push` (initial nudge on item 0), `last` (final item hits the floor).
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: dominoes({ direction: 'right' }),
 *   cues: { push: 15, last: 70 },
 *   duration: 120,
 * });
 * ```
 */
export function dominoes(options: DominoesOptions = {}): Rig {
  return {
    name: 'dominoes',
    variants: () => [1.5, 1.2, 2.0, 2.8, 0.95, 4.0],
    build(stage: Stage, ctx: RigContext, pushFactor: number): void {
      const items = options.items && options.items.length >= 2 ? options.items : DEFAULT_ITEMS;
      const dir = options.direction === 'left' ? -1 : 1;
      const floorY = options.floor ?? ctx.floor;
      const floorWidth = ctx.width * 3;
      const floorHeight = 200;

      const floor = stage.world.add({
        name: 'floor',
        outline: rect(floorWidth, floorHeight),
        x: ctx.width / 2,
        y: floorY + floorHeight / 2,
        fixed: true,
        material: { friction: 0.7, bounce: 0.08, density: 2.6 },
        sprite: { id: 'floor', width: floorWidth, height: floorHeight },
      });

      const specs = layoutDominoes(items, ctx, dir, options);
      const bodies: Body[] = specs.map((spec, i) =>
        stage.world.add({
          name: `domino-${i}`,
          outline: rect(spec.width, spec.height),
          x: spec.x,
          y: floorY - spec.height / 2,
          sleeping: true,
          // Gently taper mass along the row so a light item can still topple a larger neighbour.
          mass: 10 * powInt(0.84, i),
          material: spec.material,
          sprite: { id: spec.spriteId, width: spec.width, height: spec.height },
        }),
      );

      const nudge = (index: number, mult: number): void => {
        const body = bodies[index];
        const spec = specs[index];
        const targetSpin = spec.critSpin * mult;
        if (dir * body.spin >= targetSpin) return;
        body.sleeping = false;
        body.spin = dir * targetSpin;
        body.vx = (dir * targetSpin * spec.height) / 2;
        const liftFactor = Math.max(0, 1 - Math.abs(body.angle) / spec.tipAngle);
        body.vy = -targetSpin * spec.width * 0.5 * liftFactor;
      };

      const chainFactor = Math.max(1.05, pushFactor * 0.78);
      const lastBody = bodies[bodies.length - 1];
      let pushTime: number | undefined;
      let lastDownTime: number | undefined;
      let activeIndex = -1;

      stage.world.beforeStep((w, time) => {
        if (activeIndex < 0) {
          if (time < 4) return;
          pushTime = time;
          activeIndex = 0;
          nudge(0, pushFactor);
        }

        while (activeIndex < bodies.length - 1) {
          const curr = bodies[activeIndex];
          const next = bodies[activeIndex + 1];
          const touched =
            Math.abs(next.angle) > 0.04 ||
            dir * next.spin > 0.01 ||
            w.contacts.some(
              (c) =>
                (c.indexA === curr.index && c.indexB === next.index) ||
                (c.indexA === next.index && c.indexB === curr.index),
            );
          if (!touched) break;
          activeIndex++;
          nudge(activeIndex, chainFactor);
        }

        for (let i = 0; i <= activeIndex; i++) {
          if (Math.abs(bodies[i].angle) < specs[i].tipAngle) {
            nudge(i, 0.45);
          }
        }

        if (lastDownTime === undefined && Math.abs(lastBody.angle) > 1.0) {
          const floorHit = w.contacts.some(
            (c) =>
              c.time > time - 1 &&
              (c.speed ?? 0) > 3 &&
              ((c.indexA === lastBody.index && c.indexB === floor.index) ||
                (c.indexA === floor.index && c.indexB === lastBody.index)),
          );
          if (floorHit || Math.abs(lastBody.angle) > 1.48) {
            lastDownTime = time;
          }
        }
      });

      stage.events.push = () => pushTime;
      stage.events.last = () => lastDownTime;
      stage.penalties.push(() => (lastDownTime === undefined ? 10 : 0));
    },
  };
}
