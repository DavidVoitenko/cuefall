import {
  PI,
  clamp,
  lerp,
  rect,
  sincos,
  type Body,
  type Joint,
  type Material,
  type MaterialName,
  type Rig,
  type RigContext,
  type SpriteRef,
  type Vec2,
  type World,
} from '../core';

export interface ChainSnapOptions {
  x?: number;
  topY?: number;
  floor?: number;
  chainLength?: number;
  /** Number of rigid links (derived from `chainLength` when omitted). */
  links?: number;
  linkWidth?: number;
  /** Fractional position along the chain where the link snaps, in `(0, 1)`. */
  breakAt?: number;
  /** Initial sway angle in degrees. */
  sway?: number;
  loadWidth?: number;
  loadHeight?: number;
  loadMass?: number;
  loadMaterial?: MaterialName | Material;
  loadName?: string;
  loadSprite?: SpriteRef;
  linkSpriteId?: string;
  anchorSprite?: SpriteRef;
  /** Snap automatically at `snapAt`, or wait for an external collision on the load. */
  autoSnap?: boolean;
  snapAt?: number;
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

function buildChain(
  world: World,
  anchor: Body,
  x: number,
  topY: number,
  chainLength: number,
  linkCount: number,
  linkWidth: number,
  swayRad: number,
  linkSpriteId: string,
): { links: Body[]; joints: Joint[]; linkLen: number } {
  const linkLen = chainLength / linkCount;
  const [s, c] = sincos(swayRad);
  const links: Body[] = [];
  const joints: Joint[] = [];
  let prev: Body = anchor;
  let prevAnchor: Vec2 = [0, 0];

  for (let i = 0; i < linkCount; i++) {
    const link = world.add({
      name: `link-${i}`,
      outline: rect(linkWidth * 0.5, linkLen),
      x: x + s * linkLen * (i + 0.5),
      y: topY + c * linkLen * (i + 0.5),
      angle: -swayRad,
      group: 7,
      angularDamping: 0.01,
      material: { friction: 0.4, bounce: 0.1, density: 3 },
      sprite: { id: linkSpriteId, width: linkWidth, height: linkLen },
    });
    joints.push(world.pin(prev, prevAnchor, link, [0, -linkLen / 2]));
    links.push(link);
    prev = link;
    prevAnchor = [0, linkLen / 2];
  }
  return { links, joints, linkLen };
}

/**
 * A suspended load hangs on a segmented metal chain until one link snaps: the upper
 * tail whips upward while the load plummets to the floor.
 *
 * Cues: `snap`, `impact`.
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: chainSnap({ chainLength: 320, breakAt: 0.45 }),
 *   cues: { snap: 20, impact: 40 },
 *   duration: 90,
 * });
 * ```
 */
export function chainSnap(options: ChainSnapOptions = {}): Rig {
  return {
    name: 'chain-snap',
    variants(ctx) {
      const floorY = options.floor ?? ctx.floor;
      const topY = options.topY ?? 20;
      const loadH = options.loadHeight ?? 200;
      const maxLen = Math.max(120, Math.round(floorY - topY - loadH - 90));
      const minLen = Math.min(100, maxLen);
      const base = clamp(options.chainLength ?? 320, minLen, maxLen);
      const candidates = [
        base,
        Math.round(lerp(minLen, maxLen, 0.75)),
        Math.round(lerp(minLen, maxLen, 0.45)),
        maxLen,
        Math.round(lerp(minLen, maxLen, 0.2)),
        minLen,
      ];
      return [...new Set(candidates)];
    },
    build(stage, ctx, chainLength) {
      const { world } = stage;
      const floorY = options.floor ?? ctx.floor;
      const floor = ensureFloor(world, ctx, floorY);
      const x = options.x ?? ctx.width / 2;
      const topY = options.topY ?? 20;
      const linkW = options.linkWidth ?? 44;
      const loadW = options.loadWidth ?? 220;
      const loadH = options.loadHeight ?? 200;
      const swayRad = ((options.sway ?? 5) * PI) / 180;
      const [s, c] = sincos(swayRad);

      const anchor = world.add({
        name: 'chain-anchor',
        outline: rect(linkW, linkW),
        x,
        y: topY,
        fixed: true,
        group: 7,
        sprite: options.anchorSprite ?? { id: 'chain-anchor', width: linkW, height: linkW },
      });

      const linkCount = Math.max(3, Math.round(options.links ?? chainLength / (linkW * 1.15)));
      const { links, joints, linkLen } = buildChain(
        world,
        anchor,
        x,
        topY,
        chainLength,
        linkCount,
        linkW,
        swayRad,
        options.linkSpriteId ?? 'chain-link',
      );

      // Keep load-to-link mass ratio moderate so iterative pin joints stay taut.
      const loadMass = options.loadMass ?? links[0].mass * 8;
      const endX = x + s * chainLength;
      const endY = topY + c * chainLength;
      const load = world.add({
        name: options.loadName ?? 'load',
        outline: rect(loadW, loadH),
        x: endX + s * (loadH / 2),
        y: endY + c * (loadH / 2),
        angle: -swayRad,
        mass: loadMass,
        group: 7,
        angularDamping: 0.006,
        material: options.loadMaterial ?? 'metal',
        sprite: options.loadSprite ?? { id: 'load', width: loadW, height: loadH },
      });

      const loadAnchor: Vec2 = [0, -loadH / 2];
      world.pin(links[linkCount - 1], [0, linkLen / 2], load, loadAnchor);
      const safetyRope = world.rope(anchor, [0, 0], load, loadAnchor, chainLength);

      const breakIndex = clamp(Math.round(linkCount * (options.breakAt ?? 0.45)), 1, linkCount - 1);
      const breakJoint = joints[breakIndex];
      const autoSnap = options.autoSnap ?? true;
      const triggerTime = clamp(Math.round(options.snapAt ?? ctx.cues.snap ?? 20), 6, 120);

      let snapTime: number | undefined;
      world.beforeStep((w, t) => {
        if (snapTime !== undefined) return;
        const triggered = autoSnap
          ? t >= triggerTime
          : w.contacts.some(
              (hit) =>
                (hit.a === load.name && hit.b !== floor.name) ||
                (hit.b === load.name && hit.a !== floor.name),
            );
        if (!triggered) return;
        snapTime = t;
        breakJoint.alive = false;
        safetyRope.alive = false;
        load.group = 0;
        for (const link of links) link.group = 8;
        const upper = links[breakIndex - 1];
        const lower = links[breakIndex];
        upper.vy -= 12;
        upper.vx += 5;
        upper.spin += 0.2;
        w.wake();
        w.contacts.push({
          time: t,
          a: upper.name,
          b: lower.name,
          x: lower.x,
          y: lower.minY,
          impulse: 8,
          indexA: upper.index,
          indexB: lower.index,
          speed: 14,
        });
      });

      const impactFn = world.firstContact(load.name, floor.name);
      stage.events.snap = () => snapTime;
      stage.events.impact = impactFn;
      stage.penalties.push(() => (impactFn() === undefined ? 5 : 0));
    },
  };
}
