import {
  GRAVITY,
  MATERIALS,
  PI,
  SUBSTEPS,
  TAU,
  arcsin,
  avalanche,
  bodyOrigin,
  castShadow,
  clamp,
  counterweight,
  cradle,
  createPainter,
  drawCloth,
  drawWater,
  drop,
  ellipse,
  hypot2,
  lerp,
  powInt,
  presetLights,
  rect,
  seededRandom,
  seesaw,
  shatter,
  simulateCloth,
  simulateWater,
  sincos,
  solve,
  tower,
  type Body,
  type Cues,
  type Material,
  type Rig,
  type RigContext,
  type Simulation,
  type SpriteRef,
  type SpriteSource,
  type Stage,
  type Vec2,
  type WaterPalette,
  type World,
} from '../src';
import { BACKDROPS, createScratchSurface, drawBackdrop, type BackdropName } from './backdrop';
import { makeCarvedSlabSprite, makeConcreteSlabSprite } from './lettering';

export const STAGE_W = 1920;
export const STAGE_H = 1080;
export const FLOOR_Y = 946;
export const FPS = 30;

export type SceneAssets = Readonly<Record<string, SpriteSource | undefined>>;
export type SceneHit = Simulation['hits'][number];

export interface SceneInstance {
  draw(ctx: CanvasRenderingContext2D, frame: number): void;
  readonly hits: readonly SceneHit[];
  readonly landed: Readonly<Record<string, number>>;
  readonly stretch: number;
}

export interface SceneDef {
  readonly id: string;
  readonly title: string;
  readonly fps: number;
  readonly duration: number;
  readonly cues: Readonly<Cues>;
  readonly props: readonly string[];
  create(cues: Cues, assets: SceneAssets): SceneInstance;
  snippet(cues: Cues): string;
}

export interface CustomBodyAsset {
  readonly name: string;
  readonly image: SpriteSource;
  readonly outline: Vec2[];
  readonly width: number;
  readonly height: number;
}

interface PlacedDomino {
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly critSpin: number;
  readonly tipAngle: number;
}

const AVALANCHE_LAYERS = [2, 3, 1, 3, 2, 3, 1] as const;
const SOLVER_SUB_DT = 1 / (SUBSTEPS * 6);

const DEEP_SEA_PALETTE: WaterPalette = {
  surface: 'rgb(44, 158, 168)',
  deep: 'rgb(11, 44, 66)',
  sheen: [192, 246, 244],
  stream: [110, 212, 218],
};

function makeTimberPlank(refCanvas?: object): SpriteSource | undefined {
  const surf = createScratchSurface(920, 56, refCanvas);
  if (!surf) return undefined;
  const { ctx } = surf;
  const grad = ctx.createLinearGradient(0, 0, 0, 56);
  grad.addColorStop(0, '#c89b66');
  grad.addColorStop(0.3, '#ad7e4a');
  grad.addColorStop(1, '#755029');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 920, 56);
  ctx.fillStyle = 'rgba(255, 240, 212, 0.28)';
  ctx.fillRect(0, 0, 920, 5);
  ctx.strokeStyle = 'rgba(58, 36, 16, 0.34)';
  ctx.lineWidth = 2;
  for (let y = 13; y < 50; y += 9) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(920, y + (y % 2 === 0 ? 2 : -2));
    ctx.stroke();
  }
  ctx.fillStyle = '#3b3732';
  for (const bx of [28, 892]) {
    ctx.beginPath();
    ctx.arc(bx, 28, 7, 0, TAU);
    ctx.fill();
  }
  return surf.canvas;
}

function makeFulcrum(refCanvas?: object): SpriteSource | undefined {
  const surf = createScratchSurface(190, 190, refCanvas);
  if (!surf) return undefined;
  const { ctx } = surf;
  const grad = ctx.createLinearGradient(16, 0, 174, 190);
  grad.addColorStop(0, '#9e703f');
  grad.addColorStop(1, '#58391c');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(95, 12);
  ctx.lineTo(178, 184);
  ctx.lineTo(12, 184);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#393530';
  ctx.beginPath();
  ctx.arc(95, 48, 22, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#aba193';
  ctx.beginPath();
  ctx.arc(90, 44, 8, 0, TAU);
  ctx.fill();
  return surf.canvas;
}

function makePulleyWheel(refCanvas?: object): SpriteSource | undefined {
  const surf = createScratchSurface(160, 160, refCanvas);
  if (!surf) return undefined;
  const { ctx } = surf;
  ctx.translate(80, 80);
  const rim = ctx.createRadialGradient(-18, -18, 12, 0, 0, 76);
  rim.addColorStop(0, '#e0bc72');
  rim.addColorStop(0.7, '#9e7834');
  rim.addColorStop(1, '#543c19');
  ctx.fillStyle = rim;
  ctx.beginPath();
  ctx.arc(0, 0, 76, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#2d2822';
  ctx.beginPath();
  ctx.arc(0, 0, 58, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#bc9448';
  ctx.lineWidth = 9;
  for (let i = 0; i < 6; i++) {
    const a = (i * PI) / 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * 58, Math.sin(a) * 58);
    ctx.stroke();
  }
  ctx.fillStyle = '#d8cfc0';
  ctx.beginPath();
  ctx.arc(0, 0, 18, 0, TAU);
  ctx.fill();
  return surf.canvas;
}

function makeChainAndRigSprites(refCanvas?: object): Record<string, SpriteSource> {
  const out: Record<string, SpriteSource> = {};

  // Vertical rigid chain link used by chainSnap bodies.
  const vLink = createScratchSurface(54, 76, refCanvas);
  if (vLink) {
    const { ctx } = vLink;
    ctx.strokeStyle = '#2b2927';
    ctx.lineWidth = 15;
    ctx.beginPath();
    ctx.roundRect(11, 9, 32, 58, 16);
    ctx.stroke();
    ctx.strokeStyle = '#979188';
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.roundRect(11, 9, 32, 58, 16);
    ctx.stroke();
    out['chain-link'] = vLink.canvas;
  }

  // Horizontal link aligned along +X for rope chain rendering.
  const hLink = createScratchSurface(76, 54, refCanvas);
  if (hLink) {
    const { ctx } = hLink;
    ctx.strokeStyle = '#2b2927';
    ctx.lineWidth = 15;
    ctx.beginPath();
    ctx.roundRect(9, 11, 58, 32, 16);
    ctx.stroke();
    ctx.strokeStyle = '#9c968c';
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.roundRect(9, 11, 58, 32, 16);
    ctx.stroke();
    out['chain-rope-link'] = hLink.canvas;
  }

  const anchor = createScratchSurface(64, 64, refCanvas);
  if (anchor) {
    const { ctx } = anchor;
    ctx.fillStyle = '#383430';
    ctx.fillRect(6, 0, 52, 32);
    ctx.strokeStyle = '#878077';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(32, 34, 16, 0, PI);
    ctx.stroke();
    out['chain-anchor'] = anchor.canvas;
  }

  const bar = createScratchSurface(1320, 32, refCanvas);
  if (bar) {
    const { ctx } = bar;
    const grad = ctx.createLinearGradient(0, 0, 0, 32);
    grad.addColorStop(0, '#969087');
    grad.addColorStop(0.42, '#5c5750');
    grad.addColorStop(1, '#2f2c28');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1320, 32);
    out['cradle-bar'] = bar.canvas;
  }

  const str = createScratchSurface(8, 64, refCanvas);
  if (str) {
    str.ctx.fillStyle = '#5e5a53';
    str.ctx.fillRect(2, 0, 4, 64);
    out['cradle-string'] = str.canvas;
  }

  const rope = createScratchSurface(22, 64, refCanvas);
  if (rope) {
    const { ctx } = rope;
    ctx.fillStyle = '#a88f65';
    ctx.fillRect(2, 0, 18, 64);
    ctx.strokeStyle = '#6f5a3a';
    ctx.lineWidth = 3.2;
    for (let y = -16; y < 80; y += 12) {
      ctx.beginPath();
      ctx.moveTo(2, y);
      ctx.lineTo(20, y + 10);
      ctx.stroke();
    }
    out.rope = rope.canvas;
  }

  return out;
}

function buildSpriteMap(assets: SceneAssets, refCanvas?: object): Record<string, SpriteSource> {
  const sprites: Record<string, SpriteSource> = {};
  for (const [k, v] of Object.entries(assets)) {
    if (v) sprites[k] = v;
  }
  const beatSlab = makeCarvedSlabSprite({
    text: 'BEAT',
    width: 460,
    height: 640,
    base: assets['stone-slab'],
    refCanvas,
  });
  if (beatSlab) sprites['beat-slab'] = beatSlab;

  const concreteDomino = makeConcreteSlabSprite(assets['concrete-slab'], 180, 720, refCanvas);
  if (concreteDomino) sprites['concrete-domino'] = concreteDomino;

  const plank = makeTimberPlank(refCanvas);
  if (plank) sprites.plank = plank;
  const fulcrum = makeFulcrum(refCanvas);
  if (fulcrum) sprites.fulcrum = fulcrum;
  const pulley = makePulleyWheel(refCanvas);
  if (pulley) sprites['pulley-wheel'] = pulley;
  Object.assign(sprites, makeChainAndRigSprites(refCanvas));
  return sprites;
}

function addFloor(world: World, width: number, floorY: number): Body {
  return world.add({
    name: 'floor',
    outline: rect(width * 3, 240),
    x: width * 0.5,
    y: floorY + 120,
    fixed: true,
    material: { friction: 0.72, bounce: 0.08, density: 3 },
    sprite: { id: 'floor', width: width * 3, height: 240 },
  });
}

function polygonCenter(poly: readonly Vec2[]): Vec2 {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < poly.length; i++) {
    sx += poly[i][0];
    sy += poly[i][1];
  }
  const n = Math.max(1, poly.length);
  return [sx / n, sy / n];
}

function shatterBody(
  world: World,
  target: Body,
  outline: readonly Vec2[],
  sprite: SpriteRef,
  hitX: number,
  hitY: number,
  options: {
    count: number;
    seed: number;
    burstX: number;
    burstRadial: number;
    lift: number;
    material: Material;
    retainLower?: boolean;
  },
): void {
  const [ox, oy] = bodyOrigin(target);
  const lx = clamp(
    (hitX - ox) * target.cos + (hitY - oy) * target.sin,
    -sprite.width * 0.46,
    sprite.width * 0.46,
  );
  const ly = clamp(
    -(hitX - ox) * target.sin + (hitY - oy) * target.cos,
    -sprite.height * 0.46,
    sprite.height * 0.46,
  );

  world.remove(target);
  const pieces = shatter(outline, [lx, ly], options.count, options.seed);
  const span = Math.max(sprite.width, sprite.height) * 1.1;

  for (let i = 0; i < pieces.length; i++) {
    const poly = pieces[i];
    const [cx, cy] = polygonCenter(poly);
    const keepInFrame = options.retainLower === true && (cy >= 16 || (cy >= -45 && cx > 35));
    const shard = world.add({
      name: `${target.name}-shard-${i}`,
      outline: poly,
      x: ox,
      y: oy,
      angle: target.angle,
      material: keepInFrame
        ? { friction: 0.78, bounce: 0.08, density: options.material.density * 1.1 }
        : options.material,
      sprite: { ...sprite, clip: poly },
    });

    const dx = shard.x - hitX;
    const dy = shard.y - hitY;
    const dist = hypot2(dx, dy) || 1;
    const falloff = Math.max(0.22, 1 - dist / span);
    const scale = keepInFrame ? 0.28 : 1;

    shard.vx =
      (options.burstX * falloff * falloff + (dx / dist) * options.burstRadial * falloff) * scale;
    shard.vy =
      (-options.lift * falloff * falloff + (dy / dist) * options.burstRadial * 0.65 * falloff) *
      scale;
    shard.spin = (seededRandom(i, options.seed + 5) - 0.5) * (keepInFrame ? 0.14 : 0.3) * falloff;
  }
}

function createBeatSmashRig(): Rig {
  return {
    name: 'beat-smash',
    variants: () => [48, 56, 40, 64, 34],
    build(stage: Stage, ctx: RigContext, releaseDeg: number): void {
      const floorY = ctx.floor;
      addFloor(stage.world, ctx.width, floorY);

      const slabW = 460;
      const slabH = 640;
      const slabX = 1170;
      const slabOutline = rect(slabW, slabH);
      const slab = stage.world.add({
        name: 'slab',
        outline: slabOutline,
        x: slabX,
        y: floorY - slabH * 0.5,
        sleeping: true,
        material: MATERIALS.stone,
        sprite: { id: 'beat-slab', width: slabW, height: slabH },
      });

      const ballR = 132;
      const chainLen = 880;
      const impactY = floorY - slabH * 0.56;
      const pivotX = slabX - slabW * 0.5 - ballR * 0.45;
      const pivotY = impactY - ballR - chainLen;
      const anchor = stage.world.add({
        name: 'anchor',
        outline: rect(24, 24),
        x: pivotX,
        y: pivotY,
        fixed: true,
        group: 9,
        material: 'metal',
      });

      const rad = (releaseDeg * PI) / 180;
      const [s, c] = sincos(rad);
      const effLen = chainLen + ballR;
      const ball = stage.world.add({
        name: 'ball',
        radius: ballR,
        x: pivotX - effLen * s,
        y: pivotY + effLen * c,
        angle: rad,
        mass: 96,
        material: 'metal',
        sprite: { id: 'iron-weight', width: 264, height: 284 },
      });

      stage.world.rope(anchor, [0, 0], ball, [0, -ballR], chainLen);
      stage.ropes.push({
        width: 38,
        sprite: { id: 'chain-rope-link', width: 38, height: 38 },
        nodes: [[pivotX, pivotY], { body: ball.index, at: [0, -ballR] }],
      });

      let shattered = false;
      let prevVx = 0;
      let prevVy = 0;
      stage.world.beforeStep((w) => {
        if (shattered) return;
        const hit = w.contacts.find(
          (item) =>
            (item.indexA === ball.index && item.indexB === slab.index) ||
            (item.indexA === slab.index && item.indexB === ball.index),
        );
        if (!hit) {
          prevVx = ball.vx;
          prevVy = ball.vy;
          return;
        }
        shattered = true;
        ball.vx = prevVx * 0.46;
        ball.vy = prevVy * 0.46;
        shatterBody(
          w,
          slab,
          slabOutline,
          { id: 'beat-slab', width: slabW, height: slabH },
          hit.x,
          hit.y,
          {
            count: 30,
            seed: 11,
            burstX: 20,
            burstRadial: 15,
            lift: 11,
            material: { friction: 0.42, bounce: 0.1, density: MATERIALS.stone.density },
            retainLower: true,
          },
        );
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

function buildExponentialDominoes(): PlacedDomino[] {
  const heights = [120, 162, 219, 295, 399, 538, 726];
  const widths = [26, 34, 44, 56, 72, 92, 118];
  const specs: PlacedDomino[] = [];
  let cursor = 264;
  for (let i = 0; i < heights.length; i++) {
    const width = widths[i];
    const height = heights[i];
    const diag = hypot2(width, height);
    specs.push({
      width,
      height,
      x: cursor + width * 0.5,
      critSpin: Math.sqrt((3 * GRAVITY * (diag - height)) / (diag * diag)),
      tipAngle: arcsin(width / diag),
    });
    cursor += width + Math.round(height * 0.34);
  }
  return specs;
}

function createDominoRunRig(): Rig {
  return {
    name: 'domino-run',
    variants: () => [2.2, 1.6, 3.0, 1.2, 4.0, 0.95],
    build(stage: Stage, ctx: RigContext, pushFactor: number): void {
      const floorY = ctx.floor;
      addFloor(stage.world, ctx.width, floorY);

      const coinR = 54;
      const coin = stage.world.add({
        name: 'trigger-coin',
        radius: coinR,
        x: 158,
        y: floorY - coinR,
        material: { friction: 0.2, bounce: 0.14, density: 4 },
        sprite: { id: 'coin-gold', width: coinR * 2, height: coinR * 2 },
      });

      const specs = buildExponentialDominoes();
      const bodies: Body[] = specs.map((spec, i) =>
        stage.world.add({
          name: `domino-${i}`,
          outline: rect(spec.width, spec.height),
          x: spec.x,
          y: floorY - spec.height * 0.5,
          sleeping: true,
          mass: 10 * powInt(0.86, i),
          material: { friction: 0.65, bounce: 0.05, density: 2.6 },
          sprite: { id: 'concrete-domino', width: spec.width, height: spec.height },
        }),
      );

      const monW = 310;
      const monH = 310;
      const monOutline = rect(monW, monH);
      const monitor = stage.world.add({
        name: 'monitor',
        outline: monOutline,
        x: 1585,
        y: floorY - monH * 0.5,
        sleeping: true,
        material: MATERIALS.plastic,
        sprite: { id: 'old-monitor', width: monW, height: monH },
      });

      const nudge = (index: number, mult: number): void => {
        const body = bodies[index];
        const spec = specs[index];
        const targetSpin = spec.critSpin * mult;
        if (body.spin >= targetSpin) return;
        body.sleeping = false;
        body.spin = targetSpin;
        body.vx = targetSpin * spec.height * 0.5;
        const lift = Math.max(0, 1 - Math.abs(body.angle) / spec.tipAngle);
        body.vy = -targetSpin * spec.width * 0.5 * lift;
      };

      const chainFactor = Math.max(1.1, pushFactor * 0.82);
      const lastBody = bodies[bodies.length - 1];
      let pushTime: number | undefined;
      let lastTime: number | undefined;
      let activeIndex = -1;
      let prevVx = 0;
      let prevVy = 0;
      let prevSpin = 0;

      stage.world.beforeStep((w, time) => {
        if (pushTime === undefined) {
          if (time >= 4) {
            coin.vx = 2.6;
            coin.spin = 2.6 / coinR;
          }
          const coinHit = w.contacts.find(
            (c) =>
              (c.indexA === coin.index && c.indexB === bodies[0].index) ||
              (c.indexA === bodies[0].index && c.indexB === coin.index),
          );
          if (coinHit) {
            pushTime = coinHit.time;
            activeIndex = 0;
            nudge(0, pushFactor);
            coin.vx = -2.2;
            coin.spin = -0.04;
          }
          return;
        }

        while (activeIndex < bodies.length - 1) {
          const curr = bodies[activeIndex];
          const next = bodies[activeIndex + 1];
          const touched =
            Math.abs(next.angle) > 0.035 ||
            next.spin > 0.01 ||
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
            nudge(i, 0.52);
          }
        }

        if (lastTime === undefined) {
          const smash = w.contacts.find(
            (c) =>
              (c.indexA === lastBody.index && c.indexB === monitor.index) ||
              (c.indexA === monitor.index && c.indexB === lastBody.index),
          );
          if (!smash) {
            prevVx = lastBody.vx;
            prevVy = lastBody.vy;
            prevSpin = lastBody.spin;
            return;
          }
          lastTime = smash.time;
          lastBody.vx = prevVx * 0.72;
          lastBody.vy = prevVy * 0.72;
          lastBody.spin = Math.max(prevSpin * 0.85, 0.045);
          shatterBody(
            w,
            monitor,
            monOutline,
            { id: 'old-monitor', width: monW, height: monH },
            smash.x,
            smash.y,
            {
              count: 22,
              seed: 13,
              burstX: 14,
              burstRadial: 15,
              lift: 13,
              material: { friction: 0.58, bounce: 0.16, density: 1.4 },
            },
          );
        }
      });

      stage.events.push = () => pushTime;
      stage.events.last = () => lastTime;
      stage.penalties.push(() => (lastTime === undefined ? 10 : 0));
    },
  };
}

function createFlamingoLaunchRig(): Rig {
  const base = seesaw({
    weightSide: 'left',
    x: 880,
    plankLength: 920,
    plankThickness: 54,
    plankSprite: 'plank',
    fulcrumWidth: 190,
    fulcrumHeight: 190,
    fulcrumSprite: 'fulcrum',
    weightWidth: 260,
    weightHeight: 372,
    weightSprite: 'kettlebell',
    weightMaterial: 'metal',
    flyerWidth: 420,
    flyerHeight: 308,
    flyerSprite: 'flamingo',
    flyerMaterial: 'plastic',
    dropHeight: 520,
    landAt: [1645, 790],
    flips: 1,
  });

  return {
    name: 'flamingo-launch',
    variants: (ctx) => base.variants?.(ctx) ?? [38, 30, 48],
    build(stage, ctx, variant) {
      stage.world.add({
        name: 'armchair',
        outline: rect(410, 492),
        x: 1645,
        y: ctx.floor - 246,
        fixed: true,
        ghost: true,
        sprite: { id: 'armchair', width: 410, height: 492 },
      });
      base.build(stage, ctx, variant);
    },
  };
}

function createChainSnapTargetRig(): Rig {
  return {
    name: 'chain-snap',
    variants: () => [360, 330, 390, 300, 420],
    build(stage: Stage, ctx: RigContext, chainLength: number): void {
      const { world } = stage;
      const floorY = ctx.floor;
      const floor = addFloor(world, ctx.width, floorY);
      const x = ctx.width * 0.5;
      const topY = -140;
      const linkW = 54;
      const loadW = 418;
      const loadH = 490;
      const swayRad = (4.5 * PI) / 180;
      const [s, c] = sincos(swayRad);

      const anchor = world.add({
        name: 'chain-anchor',
        outline: rect(linkW, linkW),
        x,
        y: topY,
        fixed: true,
        group: 7,
        sprite: { id: 'chain-anchor', width: 64, height: 64 },
      });

      const linkCount = Math.max(4, Math.round(chainLength / 58));
      const linkLen = chainLength / linkCount;
      const links: Body[] = [];
      const joints = [];
      let prev: Body = anchor;
      let prevAnchor: Vec2 = [0, 0];

      for (let i = 0; i < linkCount; i++) {
        const link = world.add({
          name: `link-${i}`,
          outline: rect(linkW * 0.5, linkLen),
          x: x + s * linkLen * (i + 0.5),
          y: topY + c * linkLen * (i + 0.5),
          angle: -swayRad,
          group: 7,
          angularDamping: 0.01,
          material: { friction: 0.4, bounce: 0.1, density: 3 },
          sprite: { id: 'chain-link', width: linkW, height: linkLen * 1.14 },
        });
        joints.push(world.pin(prev, prevAnchor, link, [0, -linkLen * 0.5]));
        links.push(link);
        prev = link;
        prevAnchor = [0, linkLen * 0.5];
      }

      const endX = x + s * chainLength;
      const endY = topY + c * chainLength;
      const load = world.add({
        name: 'load',
        outline: rect(loadW, loadH),
        x: endX + s * (loadH * 0.5),
        y: endY + c * (loadH * 0.5),
        angle: -swayRad,
        mass: links[0].mass * 8,
        group: 7,
        angularDamping: 0.006,
        material: 'metal',
        sprite: { id: 'safe', width: loadW, height: loadH },
      });

      const loadAnchor: Vec2 = [0, -loadH * 0.5];
      world.pin(links[linkCount - 1], [0, linkLen * 0.5], load, loadAnchor);
      const safetyRope = world.rope(anchor, [0, 0], load, loadAnchor, chainLength);

      const clockW = 136;
      const clockH = 190;
      const clockOutline = rect(clockW, clockH);
      const clock = world.add({
        name: 'alarm-clock',
        outline: clockOutline,
        x,
        y: floorY - clockH * 0.5,
        sleeping: true,
        material: 'metal',
        sprite: { id: 'alarm-clock', width: clockW, height: clockH },
      });

      const breakIndex = clamp(linkCount - 2, 1, linkCount - 1);
      const breakJoint = joints[breakIndex];
      const triggerTime = clamp(Math.round(ctx.cues.snap ?? 28), 8, 110);

      let snapTime: number | undefined;
      let crushed = false;
      let prevLoadVy = 0;

      world.beforeStep((w, t) => {
        if (snapTime === undefined && t >= triggerTime) {
          snapTime = t;
          breakJoint.alive = false;
          safetyRope.alive = false;
          load.group = 0;
          for (const link of links) link.group = 8;
          const upper = links[breakIndex - 1];
          const lower = links[breakIndex];
          upper.vy -= 14;
          upper.vx += 6;
          upper.spin += 0.24;
          w.wake();
          w.contacts.push({
            time: t,
            a: upper.name,
            b: lower.name,
            x: lower.x,
            y: lower.minY,
            impulse: 9,
            indexA: upper.index,
            indexB: lower.index,
            speed: 15,
          });
        }

        if (snapTime !== undefined && !crushed) {
          const hit = w.contacts.find(
            (item) =>
              (item.indexA === load.index && item.indexB === clock.index) ||
              (item.indexA === clock.index && item.indexB === load.index),
          );
          if (!hit) {
            prevLoadVy = load.vy;
            return;
          }
          crushed = true;
          load.vy = Math.max(load.vy, prevLoadVy * 0.92);
          shatterBody(
            w,
            clock,
            clockOutline,
            { id: 'alarm-clock', width: clockW, height: clockH },
            hit.x,
            hit.y,
            {
              count: 16,
              seed: 19,
              burstX: 0,
              burstRadial: 22,
              lift: 9,
              material: { friction: 0.45, bounce: 0.2, density: 3.2 },
            },
          );
        }
      });

      const impactFn = world.firstContact(load.name, floor.name);
      stage.events.snap = () => snapTime;
      stage.events.impact = impactFn;
      stage.penalties.push(() => (impactFn() === undefined ? 5 : 0));
    },
  };
}

function createThreeStageRig(): Rig {
  const chainFactors = [2.1, 1.5, 3.0, 1.15, 4.0];

  const getPairs = (ctx: RigContext): readonly (readonly [number, number])[] => {
    const baseFlight =
      ctx.cues.land !== undefined && ctx.cues.launch !== undefined
        ? clamp(ctx.cues.land - ctx.cues.launch, 18, 56)
        : 36;
    const flights = [
      baseFlight,
      clamp(Math.round(baseFlight * 0.86), 18, 56),
      clamp(Math.round(baseFlight * 1.16), 18, 56),
    ];
    const out: [number, number][] = [];
    for (const cf of chainFactors) {
      for (const fl of flights) out.push([cf, fl]);
    }
    return out;
  };

  return {
    name: 'three-stage',
    variants: (ctx) => getPairs(ctx).map((_, idx) => idx),
    build(stage: Stage, ctx: RigContext, variantIndex: number): void {
      const pairs = getPairs(ctx);
      const [pushFactor, flightDuration] = pairs[variantIndex % pairs.length] ?? [2.1, 36];
      const floorY = ctx.floor;
      const floor = addFloor(stage.world, ctx.width, floorY);

      const coinR = 52;
      const coin = stage.world.add({
        name: 'trigger-coin',
        radius: coinR,
        x: 165,
        y: floorY - coinR,
        material: { friction: 0.2, bounce: 0.14, density: 4 },
        sprite: { id: 'coin-gold', width: coinR * 2, height: coinR * 2 },
      });

      const dominoDefs = [
        { width: 34, height: 165, x: 305 },
        { width: 46, height: 230, x: 409 },
        { width: 62, height: 320, x: 549 },
        { width: 82, height: 445, x: 736 },
      ] as const;

      const specs: PlacedDomino[] = dominoDefs.map((d) => {
        const diag = hypot2(d.width, d.height);
        return {
          ...d,
          critSpin: Math.sqrt((3 * GRAVITY * (diag - d.height)) / (diag * diag)),
          tipAngle: arcsin(d.width / diag),
        };
      });

      const dominoBodies: Body[] = specs.map((spec, i) =>
        stage.world.add({
          name: `domino-${i}`,
          outline: rect(spec.width, spec.height),
          x: spec.x,
          y: floorY - spec.height * 0.5,
          sleeping: true,
          mass: i === specs.length - 1 ? 14 : 10 * powInt(0.86, i),
          material: { friction: 0.65, bounce: 0.05, density: 2.6 },
          sprite: { id: 'concrete-domino', width: spec.width, height: spec.height },
        }),
      );

      const fulcrumX = 1170;
      const fulcrumW = 140;
      const fulcrumH = 140;
      const fulcrum = stage.world.add({
        name: 'fulcrum',
        outline: ellipse(fulcrumW * 0.5, fulcrumH * 0.5, 10),
        x: fulcrumX,
        y: floorY - fulcrumH * 0.5,
        fixed: true,
        group: 5,
        material: 'wood',
        sprite: { id: 'fulcrum', width: fulcrumW, height: fulcrumH },
      });

      const plankLen = 560;
      const plankThick = 40;
      const plankAngle = 0.38;
      const [ps, pc] = sincos(plankAngle);
      const plankX = fulcrumX + plankThick * 0.5 * ps;
      const plankY = floorY - fulcrumH - plankThick * 0.5 * pc;
      const plank = stage.world.add({
        name: 'plank',
        outline: rect(plankLen, plankThick),
        x: plankX,
        y: plankY,
        angle: plankAngle,
        sleeping: true,
        group: 5,
        material: { friction: 0.85, bounce: 0.04, density: 0.6 },
        sprite: { id: 'plank', width: plankLen, height: plankThick },
      });
      stage.world.pin(fulcrum, [0, -fulcrumH * 0.5], plank, [0, plankThick * 0.5]);

      const flyerW = 290;
      const flyerH = 212;
      const uFly = plankLen * 0.5 - 65;
      const surfX = plankX + uFly * pc + plankThick * 0.5 * ps;
      const surfY = plankY + uFly * ps - plankThick * 0.5 * pc;
      const flyer = stage.world.add({
        name: 'flamingo',
        outline: rect(flyerW, flyerH),
        x: surfX + flyerH * 0.5 * ps,
        y: surfY - flyerH * 0.5 * pc,
        angle: plankAngle,
        sleeping: true,
        material: { friction: 0.8, bounce: 0.12, density: 0.6 },
        sprite: { id: 'flamingo', width: flyerW, height: flyerH },
      });

      const nudge = (index: number, mult: number): void => {
        const body = dominoBodies[index];
        const spec = specs[index];
        const targetSpin = spec.critSpin * mult;
        if (body.spin >= targetSpin) return;
        body.sleeping = false;
        body.spin = targetSpin;
        body.vx = targetSpin * spec.height * 0.5;
        const lift = Math.max(0, 1 - Math.abs(body.angle) / spec.tipAngle);
        body.vy = -targetSpin * spec.width * 0.5 * lift;
      };

      const chainFactor = Math.max(1.1, pushFactor * 0.82);
      const lastDomino = dominoBodies[dominoBodies.length - 1];
      const landX = 1605;
      const destY = floorY - flyerH * 0.5;

      let pushTime: number | undefined;
      let launchTime: number | undefined;
      let launched = false;
      let landTime: number | undefined;
      let activeIndex = -1;

      stage.world.beforeStep((w, time) => {
        if (pushTime === undefined) {
          if (time >= 4) {
            coin.vx = 3.0;
            coin.spin = 3.0 / coinR;
          }
          const coinHit = w.contacts.find(
            (c) =>
              (c.indexA === coin.index && c.indexB === dominoBodies[0].index) ||
              (c.indexA === dominoBodies[0].index && c.indexB === coin.index),
          );
          if (coinHit) {
            pushTime = coinHit.time;
            activeIndex = 0;
            nudge(0, pushFactor);
            coin.vx = -2.0;
            coin.spin = -0.04;
          }
          return;
        }

        while (activeIndex < dominoBodies.length - 1) {
          const curr = dominoBodies[activeIndex];
          const next = dominoBodies[activeIndex + 1];
          const touched =
            Math.abs(next.angle) > 0.035 ||
            next.spin > 0.01 ||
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
          if (Math.abs(dominoBodies[i].angle) < specs[i].tipAngle) {
            nudge(i, 0.52);
          }
        }

        if (launchTime === undefined) {
          const hit = w.contacts.find(
            (c) =>
              (c.indexA === lastDomino.index && c.indexB === plank.index) ||
              (c.indexA === plank.index && c.indexB === lastDomino.index),
          );
          if (hit) {
            launchTime = hit.time;
            plank.sleeping = false;
            plank.spin = -0.14;
          }
          return;
        }

        if (!launched && time >= launchTime + 1) {
          launched = true;
          const remaining = Math.max(8, launchTime + flightDuration - time);
          flyer.sleeping = false;
          flyer.ghost = true;
          flyer.vx = (landX - flyer.x) / remaining;
          flyer.vy = (destY - flyer.y) / remaining - w.gravity * (remaining + SOLVER_SUB_DT) * 0.5;
          flyer.spin = (TAU - flyer.angle) / remaining;
        }

        if (launched && landTime === undefined) {
          if (time >= launchTime + flightDuration - 0.5) {
            flyer.ghost = false;
          }
          const touch = w.contacts.find(
            (c) =>
              c.time >= launchTime! + 2 &&
              ((c.indexA === flyer.index && c.indexB === floor.index) ||
                (c.indexA === floor.index && c.indexB === flyer.index)),
          );
          if (touch || time >= launchTime + flightDuration) {
            landTime = touch ? touch.time : time;
            flyer.ghost = false;
            flyer.spin *= 0.25;
            flyer.vx *= 0.35;
          }
        }
      });

      stage.events.push = () => pushTime;
      stage.events.launch = () => launchTime;
      stage.events.land = () => landTime;
      stage.penalties.push(() => (landTime === undefined ? 10 : 0));
    },
  };
}

function buildAvalancheLayers(count: number): Record<string, number> {
  const layers: Record<string, number> = { obstacle: 2, 'first-coin': 2 };
  for (let i = 1; i < count; i++) {
    layers[`coin-${i}`] = i <= 4 ? 2 : AVALANCHE_LAYERS[i % AVALANCHE_LAYERS.length];
  }
  return layers;
}

/** Only stone and concrete raise dust. Coins and toys do not. */
const STONE_RIGS: ReadonlySet<string> = new Set(['beat-smash', 'domino-run', 'chain-snap']);

function runRigScene(
  rig: Rig,
  cues: Cues,
  duration: number,
  assets: SceneAssets,
  backdrop: BackdropName,
  layers?: Readonly<Record<string, number>>,
): SceneInstance {
  const sim = solve({ rig, cues, duration, width: STAGE_W, height: STAGE_H, floor: FLOOR_Y });
  const lights = presetLights('studio', 0, { width: STAGE_W, height: STAGE_H, floorY: FLOOR_Y });
  const theme = BACKDROPS[backdrop];
  let painter: ReturnType<typeof createPainter> | null = null;

  return {
    hits: sim.hits,
    landed: sim.landed,
    stretch: sim.stretch,
    draw(ctx, frame) {
      if (!painter) {
        painter = createPainter({
          sprites: buildSpriteMap(assets, ctx.canvas),
          floor: FLOOR_Y,
          lights,
          layers,
          shadow: { surface: 'concrete', opacity: 0.72, color: theme.shadow },
          shake: { threshold: 14, maxOffset: 13, maxAngle: 0.008, decay: 6 },
          motionBlur: { shutterAngle: 180, minSpeed: 12, maxSamples: 5 },
          debris: {
            enabled: STONE_RIGS.has(rig.name),
            threshold: 12,
            dustColor: theme.dust,
            crumbColor: theme.crumb,
          },
        });
      }
      const f = clamp(frame, 0, sim.duration);
      drawBackdrop(ctx, backdrop, STAGE_W, STAGE_H, FLOOR_Y, lights, f);
      painter.draw(ctx, sim, f);
    },
  };
}

function createSatinRevealInstance(
  cues: Cues,
  duration: number,
  assets: SceneAssets,
): SceneInstance {
  const dropFrame = Math.round(cues.drop ?? 28);
  const yankFrame = Math.round(cues.yank ?? 82);
  if (dropFrame < 10 || dropFrame > duration - 44) {
    throw new Error(`Cue "drop" out of bounds (reachable range: 10..${duration - 44})`);
  }
  const minYank = dropFrame + 32;
  const maxYank = duration - 14;
  if (yankFrame < minYank || yankFrame > maxYank) {
    throw new Error(
      `Cue "yank" at frame ${yankFrame} out of bounds (reachable range: ${minYank}..${maxYank})`,
    );
  }

  // Cloth reaches topY around simulated frame 37 and drapes fully to the floor by frame 56.
  const contactSimFrame = 37;
  const simOffset = contactSimFrame - dropFrame;
  const yankSim = yankFrame + simOffset;
  const simDuration = Math.max(duration + Math.max(0, simOffset), yankSim + 40);

  const cloth = simulateCloth({
    outline: [
      [730, 375],
      [1190, 375],
      [1265, FLOOR_Y],
      [655, FLOOR_Y],
    ],
    thickness: 220,
    floor: FLOOR_Y,
    width: 1680,
    depth: 1460,
    dropAt: 0,
    yank: { frame: yankSim, x: 7.4, y: -4.5 },
    duration: simDuration,
    columns: 32,
    rows: 28,
  });

  const theme = BACKDROPS.plum;
  const lights = presetLights('studio', 0, { width: STAGE_W, height: STAGE_H, floorY: FLOOR_Y });
  // Swap invisibly only after the satin skirt has completely reached the floor.
  const swapFrame = Math.min(yankFrame - 6, dropFrame + 28);
  const hits: SceneHit[] = [
    { frame: dropFrame, a: 'satin', b: 'trophy', x: 960, y: 380, impulse: 16, speed: 14 },
    { frame: yankFrame, a: 'satin', b: 'yank', x: 1220, y: 580, impulse: 24, speed: 24 },
  ];

  return {
    hits,
    landed: { drop: dropFrame, yank: yankFrame },
    stretch: 1,
    draw(ctx, frame) {
      const f = clamp(frame, 0, duration);
      drawBackdrop(ctx, 'plum', STAGE_W, STAGE_H, FLOOR_Y, lights, f);

      const simF = f + simOffset;
      const clothOpts = {
        color: '#1d7f63',
        light: [-0.58, -0.72, 0.48] as const,
        lightColor: [255, 250, 240] as const,
        shadowColor: theme.shadow,
        scale: 0.74,
      };
      if (simF >= 0) {
        drawCloth(ctx, cloth, simF, { ...clothOpts, pass: 'back' });
      }

      const revealCake = f >= swapFrame;
      const prop = revealCake ? assets.cake : assets.trophy;
      const w = revealCake ? 530 : 410;
      const h = revealCake ? 375 : 540;
      castShadow(ctx, {
        x: 960,
        floorY: FLOOR_Y,
        width: w,
        height: h,
        elevation: 0,
        lights,
        frame: f,
        opacity: 0.7,
        surface: 'concrete',
        color: theme.shadow,
      });
      if (prop) {
        ctx.drawImage(prop, 960 - w * 0.5, FLOOR_Y - h, w, h);
      }

      if (simF >= 0) {
        drawCloth(ctx, cloth, simF, { ...clothOpts, pass: 'front' });
      }
    },
  };
}

function drawCrestTranslucency(
  ctx: CanvasRenderingContext2D,
  surface: Float32Array,
  width: number,
  floor: number,
  alpha: number,
): void {
  if (alpha <= 0.01) return;
  const cols = surface.length;
  let meanY = 0;
  for (let i = 0; i < cols; i++) meanY += surface[i];
  meanY /= Math.max(1, cols);
  const dx = width / Math.max(1, cols - 1);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, floor);
  for (let i = 0; i < cols; i++) ctx.lineTo(i * dx, surface[i]);
  ctx.lineTo(width, floor);
  ctx.closePath();
  ctx.clip();

  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < cols; i += 2) {
    const x = i * dx;
    const y = surface[i];
    const rise = clamp((meanY - y + 18) / 140, 0.14, 1);
    const bandH = 38 + rise * 68;
    const grad = ctx.createLinearGradient(x, y, x, y + bandH);
    grad.addColorStop(0, `rgba(128, 246, 232, ${(0.34 * rise * alpha).toFixed(3)})`);
    grad.addColorStop(0.55, `rgba(68, 212, 206, ${(0.16 * rise * alpha).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(32, 146, 158, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x - dx, y, dx * 2.4, bandH);
  }
  ctx.restore();
}

function createPaperFloodInstance(
  cues: Cues,
  duration: number,
  assets: SceneAssets,
): SceneInstance {
  const pourFrame = Math.round(cues.pour ?? 25);
  const waveFrame = Math.round(cues.wave ?? 62);
  if (pourFrame < 6 || pourFrame > duration - 40) {
    throw new Error(`Cue "pour" out of bounds (reachable range: 6..${duration - 40})`);
  }
  const minWave = pourFrame + 16;
  const maxWave = duration - 22;
  if (waveFrame < minWave || waveFrame > maxWave) {
    throw new Error(
      `Cue "wave" at frame ${waveFrame} out of bounds (reachable range: ${minWave}..${maxWave})`,
    );
  }

  const shipSpriteW = 760;
  const shipSpriteH = 512;
  const shipHullOutline: Vec2[] = [
    [-150, 220],
    [150, 220],
    [230, -20],
    [110, -220],
    [-110, -220],
    [-230, -20],
  ];

  const water = simulateWater({
    width: STAGE_W,
    floor: FLOOR_Y,
    startLevel: FLOOR_Y,
    level: 540,
    pourX: 310,
    pourAt: pourFrame,
    waveAt: waveFrame,
    waveHeight: 225,
    duration,
    floats: [
      {
        name: 'ship',
        x: 1080,
        y: FLOOR_Y - 220,
        outline: shipHullOutline,
        density: 0.16,
      },
    ],
  });

  const theme = BACKDROPS['dusty-rose'];
  const lights = presetLights('studio', 0, { width: STAGE_W, height: STAGE_H, floorY: FLOOR_Y });
  const hits: SceneHit[] = [
    { frame: pourFrame, a: 'water', b: 'pour', x: 310, y: FLOOR_Y - 12, impulse: 18, speed: 16 },
    { frame: waveFrame, a: 'water', b: 'wave', x: 640, y: 560, impulse: 30, speed: 28 },
    ...water.splashes.map((s) => ({
      frame: s.frame,
      a: 'water',
      b: 'splash',
      x: s.x,
      y: s.y,
      impulse: Math.min(34, s.speed * 0.9),
      speed: s.speed,
    })),
  ];

  return {
    hits,
    landed: { pour: pourFrame, wave: waveFrame },
    stretch: 1,
    draw(ctx, frame) {
      const f = clamp(frame, 0, duration);
      drawBackdrop(ctx, 'dusty-rose', STAGE_W, STAGE_H, FLOOR_Y, lights, f);

      const state = water.at(f);
      const ship = state.floats[0];
      if (ship) {
        const elev = Math.max(0, FLOOR_Y - (ship.y + 220));
        castShadow(ctx, {
          x: ship.x,
          floorY: FLOOR_Y,
          width: shipSpriteW * 0.72,
          height: shipSpriteH,
          elevation: elev,
          lights,
          frame: f,
          opacity: 0.52,
          surface: 'concrete',
          color: theme.shadow,
          angle: ship.angle,
        });
        const sprite = assets.ship;
        if (sprite) {
          ctx.save();
          ctx.translate(ship.x, ship.y);
          ctx.rotate(ship.angle);
          ctx.drawImage(sprite, -shipSpriteW * 0.5, 220 - shipSpriteH, shipSpriteW, shipSpriteH);
          ctx.restore();
        }
      }

      if (f >= pourFrame) {
        const waterAlpha = clamp((f - pourFrame) / 4, 0, 1);
        ctx.save();
        ctx.globalAlpha *= waterAlpha;
        drawWater(ctx, water, f, { palette: DEEP_SEA_PALETTE, drawFloats: false });
        ctx.restore();
        drawCrestTranslucency(ctx, state.surface, STAGE_W, FLOOR_Y, waterAlpha);
      }
    },
  };
}

function fmtCues(cues: Cues): string {
  return Object.entries(cues)
    .map(([k, v]) => `${/^[a-zA-Z_]\w*$/.test(k) ? k : `'${k}'`}: ${Math.round(v)}`)
    .join(', ');
}

export const scenes: readonly SceneDef[] = [
  {
    id: 'beat-smash',
    title: 'Beat Smash',
    fps: FPS,
    duration: 116,
    cues: { hit: 28 },
    props: ['stone-slab', 'iron-weight'],
    create: (cues, assets) => runRigScene(createBeatSmashRig(), cues, 116, assets, 'cobalt'),
    snippet: (cues) => `import { solve, wreckingBall } from 'cuefall';

const sim = solve({
  rig: wreckingBall({ side: 'left', slabWidth: 460, slabHeight: 640, chainLength: 880, shards: 30 }),
  cues: { ${fmtCues(cues)} },
  duration: 116,
});`,
  },
  {
    id: 'pharaoh-gold',
    title: "Pharaoh's Gold",
    fps: FPS,
    duration: 124,
    cues: { first: 25, buried: 80 },
    props: ['pharaoh', 'coin-gold'],
    create: (cues, assets) =>
      runRigScene(
        avalanche({
          count: 160,
          coinWidth: 98,
          coinSprites: ['coin-gold'],
          x: 960,
          spread: 620,
          spawnY: -180,
          initialSpeed: 4,
          obstacle: { x: 960, width: 470, height: 660, spriteId: 'pharaoh', material: 'metal' },
          seed: 11,
        }),
        cues,
        124,
        assets,
        'vermilion',
        buildAvalancheLayers(160),
      ),
    snippet: (cues) => `import { solve, avalanche } from 'cuefall';

const sim = solve({
  rig: avalanche({
    count: 160,
    coinWidth: 98,
    coinSprites: ['coin-gold'],
    obstacle: { width: 470, height: 660, spriteId: 'pharaoh' },
  }),
  cues: { ${fmtCues(cues)} },
  duration: 124,
});`,
  },
  {
    id: 'domino-run',
    title: 'Domino Run',
    fps: FPS,
    duration: 120,
    cues: { push: 25, last: 80 },
    props: ['concrete-slab', 'coin-gold', 'old-monitor'],
    create: (cues, assets) => runRigScene(createDominoRunRig(), cues, 120, assets, 'mustard'),
    snippet: (cues) => `import { solve, dominoes } from 'cuefall';

const sim = solve({
  rig: dominoes({
    items: Array.from({ length: 7 }, (_, i) => ({
      spriteId: 'concrete-slab',
      width: Math.round(26 * 1.29 ** i),
      height: Math.round(120 * 1.35 ** i),
      material: 'stone',
    })),
  }),
  cues: { ${fmtCues(cues)} },
  duration: 120,
});`,
  },
  {
    id: 'flamingo-launch',
    title: 'Flamingo Launch',
    fps: FPS,
    duration: 112,
    cues: { launch: 26, land: 64 },
    props: ['kettlebell', 'flamingo', 'armchair'],
    create: (cues, assets) =>
      runRigScene(createFlamingoLaunchRig(), cues, 112, assets, 'turquoise', { armchair: -1 }),
    snippet: (cues) => `import { solve, seesaw } from 'cuefall';

const sim = solve({
  rig: seesaw({
    weightSide: 'left',
    weightSprite: 'kettlebell',
    flyerSprite: 'flamingo',
    landAt: [1645, 790],
    flips: 1,
  }),
  cues: { ${fmtCues(cues)} },
  duration: 112,
});`,
  },
  {
    id: 'satin-reveal',
    title: 'Satin Reveal',
    fps: FPS,
    duration: 122,
    cues: { drop: 28, yank: 82 },
    props: ['trophy', 'cake'],
    create: (cues, assets) => createSatinRevealInstance(cues, 122, assets),
    snippet: (cues) => `import { simulateCloth, drawCloth } from 'cuefall';

const cloth = simulateCloth({
  outline: [[730, 375], [1190, 375], [1265, 946], [655, 946]],
  thickness: 220, floor: 946, width: 1680, depth: 1460,
  dropAt: ${Math.round(cues.drop ?? 28)},
  yank: { frame: ${Math.round(cues.yank ?? 82)}, x: 7.4, y: -4.5 },
  duration: 122,
});`,
  },
  {
    id: 'paper-flood',
    title: 'Paper Flood',
    fps: FPS,
    duration: 126,
    cues: { pour: 25, wave: 62 },
    props: ['ship'],
    create: (cues, assets) => createPaperFloodInstance(cues, 126, assets),
    snippet: (cues) => `import { simulateWater, drawWater } from 'cuefall';

const water = simulateWater({
  width: 1920, floor: 946, startLevel: 946, level: 540,
  pourAt: ${Math.round(cues.pour ?? 25)}, waveAt: ${Math.round(cues.wave ?? 62)}, waveHeight: 225,
  floats: [{ name: 'ship', x: 1080, density: 0.16 }],
  duration: 126,
});`,
  },
  {
    id: 'chain-snap',
    title: 'Chain Snap',
    fps: FPS,
    duration: 108,
    cues: { snap: 28, impact: 50 },
    props: ['safe', 'alarm-clock'],
    create: (cues, assets) =>
      runRigScene(createChainSnapTargetRig(), cues, 108, assets, 'bottle-green'),
    snippet: (cues) => `import { solve, chainSnap } from 'cuefall';

const sim = solve({
  rig: chainSnap({ chainLength: 360, loadWidth: 418, loadHeight: 490 }),
  cues: { ${fmtCues(cues)} },
  duration: 108,
});`,
  },
  {
    id: 'crate-tower',
    title: 'Crate Tower',
    fps: FPS,
    duration: 120,
    cues: { pull: 26, collapse: 68 },
    props: ['crate'],
    create: (cues, assets) =>
      runRigScene(
        tower({
          x: 960,
          rows: 7,
          width: 540,
          blockHeight: 146,
          plankHeight: 42,
          pullRow: 2,
          pullAt: 26,
          direction: 'right',
          blockSpriteId: 'crate',
          plankSpriteId: 'plank',
          seed: 3,
        }),
        cues,
        120,
        assets,
        'cobalt',
      ),
    snippet: (cues) => `import { solve, tower } from 'cuefall';

const sim = solve({
  rig: tower({ rows: 7, width: 540, blockHeight: 146, pullAt: 26, direction: 'right' }),
  cues: { ${fmtCues(cues)} },
  duration: 120,
});`,
  },
  {
    id: 'apple-cradle',
    title: 'Apple Cradle',
    fps: FPS,
    duration: 120,
    cues: { hit: 28, rebound: 74 },
    props: ['apple'],
    create: (cues, assets) =>
      runRigScene(
        cradle({
          count: 5,
          x: 960,
          y: 700,
          ballSize: 244,
          stringLength: 450,
          releaseAngle: 32,
          holdFrames: 6,
          direction: 'right',
          ballSpriteIds: ['apple'],
          barSprite: { id: 'cradle-bar', width: 1320, height: 32 },
          stringSprite: { id: 'cradle-string', width: 8, height: 64 },
          stringWidth: 8,
        }),
        cues,
        120,
        assets,
        'turquoise',
      ),
    snippet: (cues) => `import { solve, cradle } from 'cuefall';

const sim = solve({
  rig: cradle({ count: 5, ballSize: 244, stringLength: 450, ballSpriteIds: ['apple'] }),
  cues: { ${fmtCues(cues)} },
  duration: 120,
});`,
  },
  {
    id: 'pulley-hoist',
    title: 'Pulley Hoist',
    fps: FPS,
    duration: 112,
    cues: { release: 26, impact: 58 },
    props: ['bell', 'iron-weight'],
    create: (cues, assets) =>
      runRigScene(
        counterweight({
          direction: 'right',
          lightX: 600,
          heavyX: 1320,
          pulleyY: 145,
          wheelRadius: 78,
          lightWidth: 370,
          lightHeight: 400,
          heavyWidth: 390,
          heavyHeight: 420,
          heavyStartY: 380,
          heavyMass: 2.8,
          releaseAt: 26,
          lightSprite: { id: 'bell', width: 370, height: 400 },
          heavySprite: { id: 'iron-weight', width: 390, height: 420 },
          wheelSprite: { id: 'pulley-wheel', width: 156, height: 156 },
          ropeSprite: { id: 'rope', width: 22, height: 64 },
          ropeWidth: 22,
        }),
        cues,
        112,
        assets,
        'plum',
      ),
    snippet: (cues) => `import { solve, counterweight } from 'cuefall';

const sim = solve({
  rig: counterweight({ heavyMass: 2.8, lightWidth: 370, heavyWidth: 390, releaseAt: 26 }),
  cues: { ${fmtCues(cues)} },
  duration: 112,
});`,
  },
  {
    id: 'three-stage',
    title: 'Chain Reaction',
    fps: FPS,
    duration: 128,
    cues: { push: 26, launch: 60, land: 96 },
    props: ['coin-gold', 'concrete-slab', 'flamingo'],
    create: (cues, assets) => runRigScene(createThreeStageRig(), cues, 128, assets, 'bottle-green'),
    snippet: (cues) => `import { solve } from 'cuefall';

const sim = solve({
  rig: threeStageRig, // coin -> concrete dominoes -> seesaw -> flamingo
  cues: { ${fmtCues(cues)} },
  duration: 128,
});`,
  },
];

export function createCustomDropScene(body: CustomBodyAsset): SceneDef {
  return {
    id: 'custom-png',
    title: body.name,
    fps: FPS,
    duration: 108,
    cues: { impact: 28 },
    props: [],
    create: (cues, assets) =>
      runRigScene(
        drop({
          name: 'custom-body',
          x: STAGE_W * 0.5,
          width: body.width,
          height: body.height,
          outline: body.outline,
          angle: 0.34,
          spin: 0.04,
          material: 'plastic',
          sprite: { id: 'custom-body', width: body.width, height: body.height },
        }),
        cues,
        108,
        { ...assets, 'custom-body': body.image },
        'cobalt',
      ),
    snippet: (
      cues,
    ) => `import { solve, drop, outlineFromAlpha, normalsFromAlpha, createRelight } from 'cuefall';

const outline = outlineFromAlpha(imageData, { maxPoints: 14 });
const normals = normalsFromAlpha(imageData, { roundness: 0.78 });
const sim = solve({
  rig: drop({ outline, width: ${Math.round(body.width)}, height: ${Math.round(body.height)}, material: 'plastic' }),
  cues: { ${fmtCues(cues)} },
  duration: 108,
});`,
  };
}
