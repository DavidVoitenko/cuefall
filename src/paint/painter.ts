import { TAU, clamp, hypot2, lerp, sincos } from '../core/math';
import type { BodyState, Simulation, SpriteRef, Vec2 } from '../core/types';
import { SHADOW_MAX_OPACITY, computeShadows, type ShadowEllipse } from '../light/shadow';
import type { Light, Rgb } from '../light/types';
import { drawRopes } from './chains';
import { cameraShake, drawImpactDebris, resolveDebrisConfig, resolveShakeConfig } from './effects';
import type {
  CameraConfig,
  CameraState,
  LayeredBodyState,
  MotionBlurConfig,
  PaintContext2D,
  Painter,
  PainterOptions,
  ShadowConfig,
  SpriteSource,
} from './types';

const DEFAULT_SHADOW: Required<ShadowConfig> = {
  enabled: true,
  opacity: 0.85,
  surface: 'concrete',
  color: [22, 18, 14],
  direction: 'back',
};

const DEFAULT_BLUR: Required<MotionBlurConfig> = {
  enabled: true,
  shutterAngle: 180,
  minSpeed: 6,
  maxSamples: 8,
};

const DEFAULT_MATERIAL_RGB: Rgb = [164, 152, 134];
const SHADOW_GAIN = 0.55;

interface DrawableEntry {
  readonly body: LayeredBodyState;
  readonly sprite: SpriteRef;
  readonly image: SpriteSource;
  readonly layer: number;
}

interface ShadowItem {
  readonly ellipse: ShadowEllipse;
  readonly tight: boolean;
}

interface ScratchSurface {
  readonly canvas: SpriteSource;
  readonly ctx: PaintContext2D;
  readonly width: number;
  readonly height: number;
  readonly ctor: unknown;
}

function createScratchSurface(
  width: number,
  height: number,
  refCanvas?: object,
): ScratchSurface | null {
  const w = Math.max(1, Math.ceil(width / 64) * 64);
  const h = Math.max(1, Math.ceil(height / 64) * 64);
  const ctor = refCanvas ? refCanvas.constructor : null;

  if (
    refCanvas &&
    typeof ctor === 'function' &&
    (typeof HTMLCanvasElement === 'undefined' || !(refCanvas instanceof HTMLCanvasElement))
  ) {
    try {
      const Ctor = ctor as new (
        cw: number,
        ch: number,
      ) => {
        readonly width: number;
        readonly height: number;
        getContext(kind: '2d'): PaintContext2D | null;
      };
      const canvas = new Ctor(w, h);
      const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (ctx && ctx.clearRect && ctx.fillRect) {
        return { canvas: canvas as unknown as SpriteSource, ctx, width: w, height: h, ctor };
      }
    } catch {
      // Fall through to standard DOM / OffscreenCanvas constructors.
    }
  }

  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d') as PaintContext2D | null;
    if (ctx && ctx.clearRect && ctx.fillRect) {
      return { canvas, ctx, width: w, height: h, ctor };
    }
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d') as PaintContext2D | null;
    if (ctx && ctx.clearRect && ctx.fillRect) {
      return { canvas, ctx, width: w, height: h, ctor };
    }
  }

  return null;
}

function resolveShadowConfig(shadow?: boolean | ShadowConfig): Required<ShadowConfig> {
  if (shadow === false) return { ...DEFAULT_SHADOW, enabled: false };
  if (shadow === true || shadow === undefined) return DEFAULT_SHADOW;
  return {
    enabled: shadow.enabled ?? DEFAULT_SHADOW.enabled,
    opacity: shadow.opacity ?? DEFAULT_SHADOW.opacity,
    surface: shadow.surface ?? DEFAULT_SHADOW.surface,
    color: shadow.color ?? DEFAULT_SHADOW.color,
    direction: shadow.direction ?? DEFAULT_SHADOW.direction,
  };
}

function resolveBlurConfig(blur?: boolean | MotionBlurConfig): Required<MotionBlurConfig> {
  if (blur === false) return { ...DEFAULT_BLUR, enabled: false };
  if (blur === true || blur === undefined) return DEFAULT_BLUR;
  return {
    enabled: blur.enabled ?? DEFAULT_BLUR.enabled,
    shutterAngle: clamp(blur.shutterAngle ?? DEFAULT_BLUR.shutterAngle, 0, 360),
    minSpeed: Math.max(0.5, blur.minSpeed ?? DEFAULT_BLUR.minSpeed),
    maxSamples: Math.max(2, Math.round(blur.maxSamples ?? DEFAULT_BLUR.maxSamples)),
  };
}

function resolveCamera(camera: CameraConfig | undefined, frame: number): CameraState | null {
  if (!camera) return null;
  const state = typeof camera === 'function' ? camera(frame) : camera;
  if (!Number.isFinite(state.zoom) || state.zoom <= 0) return null;
  if (Math.abs(state.zoom - 1) < 1e-6) return null;
  return state;
}

function resolveLayer(body: LayeredBodyState, layers?: Readonly<Record<string, number>>): number {
  if (typeof body.layer === 'number') return body.layer;
  if (layers) {
    const byName = layers[body.name];
    if (typeof byName === 'number') return byName;
    if (body.sprite) {
      const bySprite = layers[body.sprite.id];
      if (typeof bySprite === 'number') return bySprite;
    }
  }
  return 0;
}

function bodyBottomY(body: BodyState, sprite: SpriteRef): number {
  const [s, c] = sincos(body.angle);
  if (sprite.clip && sprite.clip.length >= 3) {
    const flipX = sprite.flip ? -1 : 1;
    let maxY = -Infinity;
    for (let i = 0; i < sprite.clip.length; i++) {
      const lx = sprite.clip[i][0] * flipX;
      const ly = sprite.clip[i][1];
      const wy = body.y + lx * s + ly * c;
      if (wy > maxY) maxY = wy;
    }
    return maxY;
  }
  const halfExtentY = (Math.abs(s) * sprite.width + Math.abs(c) * sprite.height) * 0.5;
  return body.y + halfExtentY;
}

function ambientDropEllipse(
  x: number,
  floorY: number,
  width: number,
  elevation: number,
  opacity: number,
  color: Rgb,
): ShadowEllipse | null {
  if (elevation <= 0 || opacity <= 0.01) return null;
  const refHeight = Math.max(360, floorY * 0.78);
  const hNorm = clamp(elevation / refHeight, 0, 1);
  const fade = ((1 - hNorm) * (1 - hNorm)) / (1 + elevation / 240);
  const alpha = fade * 0.55 * opacity;
  if (alpha <= 0.008) return null;

  const soften = 1 + elevation / 220;
  return {
    cx: x,
    cy: floorY,
    rx: Math.max(6, width * 0.48 * soften),
    ry: Math.max(3, Math.min(48, width * 0.1 * soften)),
    skewX: 0,
    opacity: alpha,
    color,
  };
}

function drawMaskEllipse(
  ctx: PaintContext2D,
  ellipse: ShadowEllipse,
  tight: boolean,
  offsetX: number,
  offsetY: number,
): void {
  const peak = Math.round(clamp(ellipse.opacity, 0, 1) * 255);
  if (peak <= 0) return;

  ctx.save();
  ctx.globalCompositeOperation = 'lighten';
  ctx.globalAlpha = 1;
  ctx.translate(ellipse.cx - offsetX, ellipse.cy - offsetY);
  if (ellipse.skewX !== 0) {
    ctx.transform(1, 0, ellipse.skewX, 1, 0, 0);
  }
  ctx.scale(ellipse.rx, ellipse.ry);

  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  if (tight) {
    const p0 = Math.round(peak * 0.95);
    const p1 = Math.round(peak * 0.48);
    grad.addColorStop(0, `rgb(${p0},${p0},${p0})`);
    grad.addColorStop(0.55, `rgb(${p1},${p1},${p1})`);
    grad.addColorStop(1, 'rgb(0,0,0)');
  } else {
    const p0 = Math.round(peak * 0.85);
    const p1 = Math.round(peak * 0.42);
    const p2 = Math.round(peak * 0.12);
    grad.addColorStop(0, `rgb(${p0},${p0},${p0})`);
    grad.addColorStop(0.45, `rgb(${p1},${p1},${p1})`);
    grad.addColorStop(0.78, `rgb(${p2},${p2},${p2})`);
    grad.addColorStop(1, 'rgb(0,0,0)');
  }

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawFallbackShadowEllipse(
  ctx: PaintContext2D,
  ellipse: ShadowEllipse,
  tight: boolean,
): void {
  const alpha = Math.min(SHADOW_MAX_OPACITY, ellipse.opacity * SHADOW_GAIN);
  if (alpha <= 0.004) return;
  const [r, g, b] = ellipse.color;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(ellipse.cx, ellipse.cy);
  if (ellipse.skewX !== 0) ctx.transform(1, 0, ellipse.skewX, 1, 0, 0);
  ctx.scale(ellipse.rx, ellipse.ry);

  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, `rgba(${r},${g},${b},${tight ? 0.95 : 0.85})`);
  grad.addColorStop(0.55, `rgba(${r},${g},${b},0.42)`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function tracePolygon(ctx: PaintContext2D, points: readonly Vec2[], dx: number, dy: number): void {
  ctx.beginPath();
  ctx.moveTo(points[0][0] + dx, points[0][1] + dy);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i][0] + dx, points[i][1] + dy);
  }
  ctx.closePath();
}

function primaryLightDir(lights: readonly Light[], x: number, y: number): Vec2 {
  if (lights.length === 0) return [-0.62, -0.78];
  const dx = lights[0].x - x;
  const dy = lights[0].y - y;
  const len = hypot2(dx, dy);
  return len > 1e-4 ? [dx / len, dy / len] : [-0.62, -0.78];
}

function drawShardClip(
  ctx: PaintContext2D,
  image: SpriteSource,
  sprite: SpriteRef,
  pts: readonly Vec2[],
  x: number,
  y: number,
  angle: number,
  drawX: number,
  drawY: number,
  lights: readonly Light[],
  materialRgb: Rgb,
  explicitEdgeColor: string | undefined,
): void {
  const thickness = clamp(Math.min(sprite.width, sprite.height) * 0.022, 6, 10);
  const worldEx = thickness * 0.65;
  const worldEy = thickness * 0.76;
  const [sinA, cosA] = sincos(angle);
  const flipX = sprite.flip ? -1 : 1;
  const tx = flipX * (worldEx * cosA + worldEy * sinA);
  const ty = -worldEx * sinA + worldEy * cosA;
  const [lightDx, lightDy] = primaryLightDir(lights, x, y);
  const [mr, mg, mb] = materialRgb;

  let signedArea = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    signedArea += p[0] * q[1] - q[0] * p[1];
  }
  const outSign = signedArea >= 0 ? 1 : -1;

  // Extruded chunk back and shaded side walls in dark material tone.
  tracePolygon(ctx, pts, tx, ty);
  ctx.fillStyle = `rgb(${Math.round(mr * 0.34)},${Math.round(mg * 0.32)},${Math.round(mb * 0.3)})`;
  ctx.fill();

  const facings: number[] = [];
  const normals: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const len = hypot2(ex, ey) || 1;
    const lnx = (outSign * ey) / len;
    const lny = (-outSign * ex) / len;
    normals.push([lnx, lny]);

    const wnx = flipX * lnx * cosA - lny * sinA;
    const wny = flipX * lnx * sinA + lny * cosA;
    const facing = wnx * lightDx + wny * lightDy;
    facings.push(facing);

    const wallTone = lerp(0.28, 0.56, clamp((facing + 1) * 0.5, 0, 1));
    ctx.fillStyle = `rgb(${Math.round(mr * wallTone)},${Math.round(mg * wallTone * 0.97)},${Math.round(mb * wallTone * 0.93)})`;
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    ctx.lineTo(q[0], q[1]);
    ctx.lineTo(q[0] + tx, q[1] + ty);
    ctx.lineTo(p[0] + tx, p[1] + ty);
    ctx.closePath();
    ctx.fill();
  }

  ctx.save();
  tracePolygon(ctx, pts, 0, 0);
  ctx.clip();
  ctx.drawImage(image, drawX, drawY, sprite.width, sprite.height);
  ctx.restore();

  // Directional fracture bevel: thin lit edge toward light, dark edge opposite, no full outline.
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < pts.length; i++) {
    const facing = facings[i];
    if (Math.abs(facing) <= 0.15) continue;
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const [lnx, lny] = normals[i];

    if (facing > 0.15) {
      const bevelW = clamp(thickness * (0.22 + 0.16 * facing), 1.6, 3.2);
      const inset = bevelW * 0.35;
      ctx.strokeStyle =
        explicitEdgeColor ??
        `rgba(${Math.round(lerp(mr, 255, 0.62))},${Math.round(lerp(mg, 255, 0.6))},${Math.round(lerp(mb, 255, 0.55))},${(0.5 + 0.38 * facing).toFixed(2)})`;
      ctx.lineWidth = bevelW;
      ctx.beginPath();
      ctx.moveTo(p[0] - lnx * inset, p[1] - lny * inset);
      ctx.lineTo(q[0] - lnx * inset, q[1] - lny * inset);
      ctx.stroke();
    } else {
      const dark = -facing;
      const bevelW = clamp(thickness * (0.2 + 0.14 * dark), 1.5, 2.8);
      const inset = bevelW * 0.35;
      ctx.strokeStyle = `rgba(${Math.round(mr * 0.24)},${Math.round(mg * 0.22)},${Math.round(mb * 0.2)},${(0.48 + 0.38 * dark).toFixed(2)})`;
      ctx.lineWidth = bevelW;
      ctx.beginPath();
      ctx.moveTo(p[0] - lnx * inset, p[1] - lny * inset);
      ctx.lineTo(q[0] - lnx * inset, q[1] - lny * inset);
      ctx.stroke();
    }
  }
}

function drawSingleSprite(
  ctx: PaintContext2D,
  image: SpriteSource,
  sprite: SpriteRef,
  x: number,
  y: number,
  angle: number,
  lights: readonly Light[],
  materialRgb: Rgb,
  explicitEdgeColor: string | undefined,
): void {
  const ox = sprite.offset ? sprite.offset[0] : 0;
  const oy = sprite.offset ? sprite.offset[1] : 0;
  const drawX = -sprite.width * 0.5 + ox;
  const drawY = -sprite.height * 0.5 + oy;

  ctx.save();
  ctx.translate(x, y);
  if (angle !== 0) ctx.rotate(angle);
  if (sprite.flip) ctx.scale(-1, 1);

  if (sprite.clip && sprite.clip.length >= 3) {
    drawShardClip(
      ctx,
      image,
      sprite,
      sprite.clip,
      x,
      y,
      angle,
      drawX,
      drawY,
      lights,
      materialRgb,
      explicitEdgeColor,
    );
  } else {
    ctx.drawImage(image, drawX, drawY, sprite.width, sprite.height);
  }
  ctx.restore();
}

function indexByBody(states: readonly BodyState[]): Map<number, BodyState> {
  const map = new Map<number, BodyState>();
  for (let i = 0; i < states.length; i++) {
    map.set(states[i].index, states[i]);
  }
  return map;
}

function isCueEventFrame(simulation: Simulation, frame: number): boolean {
  for (const cueFrame of Object.values(simulation.landed)) {
    if (Math.abs(frame - cueFrame) <= 0.55) return true;
  }
  return false;
}

function isBodyImpacting(hits: Simulation['hits'], body: BodyState, frame: number): boolean {
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    if (hit.impulse < 2) continue;
    if (Math.abs(frame - hit.frame) > 0.55) continue;
    if (
      hit.a === body.name ||
      hit.b === body.name ||
      hit.indexA === body.index ||
      hit.indexB === body.index
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Creates a deterministic Canvas 2D painter for cuefall simulations with layer sorting,
 * non-stacking floor shadows, extruded shard bevels, metallic chain links,
 * solid-core motion blur, camera zoom/shake, and settling stone debris.
 */
export function createPainter(options: PainterOptions): Painter {
  const shadowCfg = resolveShadowConfig(options.shadow);
  const shakeCfg = resolveShakeConfig(options.shake);
  const blurCfg = resolveBlurConfig(options.motionBlur);
  const debrisCfg = resolveDebrisConfig(options.debris);
  const explicitDebrisDust =
    typeof options.debris === 'object' &&
    options.debris !== null &&
    options.debris.dustColor !== undefined;
  const explicitDebrisCrumb =
    typeof options.debris === 'object' &&
    options.debris !== null &&
    options.debris.crumbColor !== undefined;
  const explicitEdgeColor = options.shardEdgeColor;
  const lights = options.lights ?? [];

  let shadowScratch: ScratchSurface | null = null;
  let blurScratch: ScratchSurface | null = null;
  let sampleScratch: ScratchSurface | null = null;
  let colorScratch: ScratchSurface | null = null;
  const colorCache = new Map<string, Rgb | null>();

  function acquireSurface(
    current: ScratchSurface | null,
    w: number,
    h: number,
    refCanvas?: object,
  ): ScratchSurface | null {
    const ctor = refCanvas ? refCanvas.constructor : null;
    if (current && current.width >= w && current.height >= h && current.ctor === ctor) {
      return current;
    }
    const targetW = current && current.ctor === ctor ? Math.max(current.width, w) : w;
    const targetH = current && current.ctor === ctor ? Math.max(current.height, h) : h;
    return createScratchSurface(targetW, targetH, refCanvas);
  }

  function sampleSpriteRgb(id: string, image: SpriteSource, refCanvas?: object): Rgb | undefined {
    const cached = colorCache.get(id);
    if (cached !== undefined) return cached ?? undefined;

    colorScratch = acquireSurface(colorScratch, 16, 16, refCanvas);
    const sctx = colorScratch?.ctx;
    if (!sctx || !sctx.clearRect || !sctx.getImageData) return undefined;

    sctx.save();
    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = 'source-over';
    sctx.clearRect(0, 0, 16, 16);
    sctx.drawImage(image, 0, 0, 16, 16);
    sctx.restore();

    const data = sctx.getImageData(0, 0, 16, 16).data;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      rSum += data[i];
      gSum += data[i + 1];
      bSum += data[i + 2];
      count++;
    }
    const rgb: Rgb | null =
      count > 0
        ? [Math.round(rSum / count), Math.round(gSum / count), Math.round(bSum / count)]
        : null;
    colorCache.set(id, rgb);
    return rgb ?? undefined;
  }

  function drawShadowLayer(
    ctx: PaintContext2D,
    drawables: readonly DrawableEntry[],
    frame: number,
  ): void {
    const items: ShadowItem[] = [];
    for (let i = 0; i < drawables.length; i++) {
      const { body, sprite } = drawables[i];
      const bottom = bodyBottomY(body, sprite);
      const elevation = Math.max(0, options.floor - bottom);
      const plan = computeShadows({
        x: body.x,
        floorY: options.floor,
        width: sprite.width,
        height: sprite.height,
        elevation,
        lights,
        frame,
        opacity: shadowCfg.opacity,
        surface: shadowCfg.surface,
        color: shadowCfg.color,
        direction: shadowCfg.direction,
        angle: body.angle,
      });
      for (let j = 0; j < plan.casts.length; j++) {
        items.push({ ellipse: plan.casts[j], tight: false });
      }
      if (plan.contact) {
        items.push({ ellipse: plan.contact, tight: true });
      }
      if (lights.length === 0) {
        const ambient = ambientDropEllipse(
          body.x,
          options.floor,
          sprite.width,
          elevation,
          shadowCfg.opacity,
          shadowCfg.color,
        );
        if (ambient) items.push({ ellipse: ambient, tight: false });
      }
    }
    if (items.length === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < items.length; i++) {
      const e = items[i].ellipse;
      const extX = e.rx + Math.abs(e.skewX) * e.ry + 4;
      const extY = e.ry + 4;
      if (e.cx - extX < minX) minX = e.cx - extX;
      if (e.cx + extX > maxX) maxX = e.cx + extX;
      if (e.cy - extY < minY) minY = e.cy - extY;
      if (e.cy + extY > maxY) maxY = e.cy + extY;
    }

    const boxX = Math.floor(minX);
    const boxY = Math.floor(minY);
    const boxW = clamp(Math.ceil(maxX) - boxX, 1, 3072);
    const boxH = clamp(Math.ceil(maxY) - boxY, 1, 1536);

    shadowScratch = acquireSurface(shadowScratch, boxW, boxH, ctx.canvas);
    const sctx = shadowScratch?.ctx;
    if (!shadowScratch || !sctx || !sctx.fillRect || !sctx.getImageData || !sctx.putImageData) {
      for (let i = 0; i < items.length; i++) {
        drawFallbackShadowEllipse(ctx, items[i].ellipse, items[i].tight);
      }
      return;
    }

    // Accumulate shadow intensity with lighten (pixelwise max) so overlaps never stack darker.
    sctx.save();
    sctx.globalCompositeOperation = 'source-over';
    sctx.globalAlpha = 1;
    sctx.fillStyle = '#000000';
    sctx.fillRect(0, 0, boxW, boxH);
    for (let i = 0; i < items.length; i++) {
      drawMaskEllipse(sctx, items[i].ellipse, items[i].tight, boxX, boxY);
    }
    sctx.restore();

    const img = sctx.getImageData(0, 0, boxW, boxH);
    const px = img.data;
    const [sr, sg, sb] = [
      Math.round(shadowCfg.color[0] * 0.55),
      Math.round(shadowCfg.color[1] * 0.55),
      Math.round(shadowCfg.color[2] * 0.55),
    ];
    const capByte = Math.floor(SHADOW_MAX_OPACITY * 255);
    for (let p = 0; p < px.length; p += 4) {
      const intensity = px[p];
      if (intensity === 0) {
        px[p + 3] = 0;
      } else {
        px[p] = sr;
        px[p + 1] = sg;
        px[p + 2] = sb;
        px[p + 3] = Math.min(capByte, Math.round(intensity * SHADOW_GAIN));
      }
    }
    sctx.putImageData(img, 0, 0);
    ctx.drawImage(shadowScratch.canvas, 0, 0, boxW, boxH, boxX, boxY, boxW, boxH);
  }

  function drawEntryWithBlur(
    ctx: PaintContext2D,
    entry: DrawableEntry,
    prev: BodyState | undefined,
    next: BodyState | undefined,
    dt: number,
    sharpFrame: boolean,
    hits: Simulation['hits'],
    frame: number,
  ): void {
    const { body, sprite, image } = entry;
    const materialRgb = sampleSpriteRgb(sprite.id, image, ctx.canvas) ?? DEFAULT_MATERIAL_RGB;

    if (
      !blurCfg.enabled ||
      sharpFrame ||
      !prev ||
      !next ||
      !prev.visible ||
      !next.visible ||
      dt <= 1e-4 ||
      isBodyImpacting(hits, body, frame)
    ) {
      drawSingleSprite(
        ctx,
        image,
        sprite,
        body.x,
        body.y,
        body.angle,
        lights,
        materialRgb,
        explicitEdgeColor,
      );
      return;
    }

    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const dAngle = next.angle - prev.angle;
    const span = hypot2(dx, dy) + Math.abs(dAngle) * Math.max(sprite.width, sprite.height) * 0.35;
    const speedPerFrame = span / dt;

    if (speedPerFrame < blurCfg.minSpeed) {
      drawSingleSprite(
        ctx,
        image,
        sprite,
        body.x,
        body.y,
        body.angle,
        lights,
        materialRgb,
        explicitEdgeColor,
      );
      return;
    }

    const samples = clamp(Math.round(span / 4) + 2, 3, blurCfg.maxSamples);
    const ox = sprite.offset ? sprite.offset[0] : 0;
    const oy = sprite.offset ? sprite.offset[1] : 0;
    const pad = Math.ceil(hypot2(sprite.width, sprite.height) * 0.5 + hypot2(ox, oy) + 16);
    const boxX = Math.floor(Math.min(prev.x, body.x, next.x) - pad);
    const boxY = Math.floor(Math.min(prev.y, body.y, next.y) - pad);
    const boxW = clamp(Math.ceil(Math.max(prev.x, body.x, next.x) + pad) - boxX, 1, 2400);
    const boxH = clamp(Math.ceil(Math.max(prev.y, body.y, next.y) + pad) - boxY, 1, 1600);

    blurScratch = acquireSurface(blurScratch, boxW, boxH, ctx.canvas);
    const bctx = blurScratch?.ctx;
    if (!blurScratch || !bctx || !bctx.clearRect || !bctx.fillRect) {
      // Fallback without offscreen canvas: draw center first at full alpha so core stays solid.
      const order: number[] = [];
      const mid = Math.floor((samples - 1) / 2);
      order.push(mid);
      for (let step = 1; order.length < samples; step++) {
        if (mid - step >= 0) order.push(mid - step);
        if (mid + step < samples) order.push(mid + step);
      }
      for (let i = 0; i < order.length; i++) {
        const u = order[i] / (samples - 1);
        const sx = u < 0.5 ? lerp(prev.x, body.x, u * 2) : lerp(body.x, next.x, (u - 0.5) * 2);
        const sy = u < 0.5 ? lerp(prev.y, body.y, u * 2) : lerp(body.y, next.y, (u - 0.5) * 2);
        const sa =
          u < 0.5
            ? lerp(prev.angle, body.angle, u * 2)
            : lerp(body.angle, next.angle, (u - 0.5) * 2);
        ctx.save();
        ctx.globalAlpha *= 1 / (i + 1);
        drawSingleSprite(ctx, image, sprite, sx, sy, sa, lights, materialRgb, explicitEdgeColor);
        ctx.restore();
      }
      return;
    }

    const isShard = Boolean(sprite.clip && sprite.clip.length >= 3);
    if (isShard) {
      sampleScratch = acquireSurface(sampleScratch, boxW, boxH, ctx.canvas);
    }

    // Running average on the object's own canvas: each step mixes 1/(i+1) of sample i with i/(i+1) accumulated.
    bctx.save();
    bctx.globalCompositeOperation = 'source-over';
    bctx.globalAlpha = 1;
    bctx.clearRect(0, 0, boxW, boxH);

    for (let i = 0; i < samples; i++) {
      const u = i / (samples - 1);
      const sx = u < 0.5 ? lerp(prev.x, body.x, u * 2) : lerp(body.x, next.x, (u - 0.5) * 2);
      const sy = u < 0.5 ? lerp(prev.y, body.y, u * 2) : lerp(body.y, next.y, (u - 0.5) * 2);
      const sa =
        u < 0.5 ? lerp(prev.angle, body.angle, u * 2) : lerp(body.angle, next.angle, (u - 0.5) * 2);
      const weight = 1 / (i + 1);

      if (i > 0) {
        bctx.globalCompositeOperation = 'destination-out';
        bctx.globalAlpha = weight;
        bctx.fillStyle = '#000000';
        bctx.fillRect(0, 0, boxW, boxH);
        bctx.globalCompositeOperation = 'lighter';
      } else {
        bctx.globalCompositeOperation = 'source-over';
      }

      bctx.globalAlpha = weight;
      if (isShard && sampleScratch?.ctx.clearRect) {
        const sc = sampleScratch.ctx;
        sc.save();
        sc.globalCompositeOperation = 'source-over';
        sc.globalAlpha = 1;
        sc.clearRect?.(0, 0, boxW, boxH);
        drawSingleSprite(
          sc,
          image,
          sprite,
          sx - boxX,
          sy - boxY,
          sa,
          lights,
          materialRgb,
          explicitEdgeColor,
        );
        sc.restore();
        bctx.drawImage(sampleScratch.canvas, 0, 0, boxW, boxH, 0, 0, boxW, boxH);
      } else {
        drawSingleSprite(
          bctx,
          image,
          sprite,
          sx - boxX,
          sy - boxY,
          sa,
          lights,
          materialRgb,
          explicitEdgeColor,
        );
      }
    }
    bctx.restore();

    ctx.drawImage(blurScratch.canvas, 0, 0, boxW, boxH, boxX, boxY, boxW, boxH);
  }

  return {
    shakeAt(simulation: Simulation, frame: number) {
      return cameraShake(simulation.hits, frame, shakeCfg);
    },

    draw(ctx: PaintContext2D, simulation: Simulation, frame: number): void {
      const shake = cameraShake(simulation.hits, frame, shakeCfg);
      const hasShake = shake.x !== 0 || shake.y !== 0 || shake.angle !== 0;
      const cam = resolveCamera(options.camera, frame);

      const rawBodies = simulation.at(frame) as readonly LayeredBodyState[];
      const drawables: DrawableEntry[] = [];
      const bodySprites = new Map<string, { id: string; image: SpriteSource }>();
      let shardSpriteFallback: { id: string; image: SpriteSource } | undefined;

      for (let i = 0; i < rawBodies.length; i++) {
        const body = rawBodies[i];
        if (!body.visible || !body.sprite) continue;
        const image = options.sprites[body.sprite.id];
        if (!image) continue;
        bodySprites.set(body.name, { id: body.sprite.id, image });
        if (body.sprite.clip && !shardSpriteFallback) {
          shardSpriteFallback = { id: body.sprite.id, image };
        }
        drawables.push({
          body,
          sprite: body.sprite,
          image,
          layer: resolveLayer(body, options.layers),
        });
      }
      drawables.sort((a, b) => a.layer - b.layer || a.body.index - b.body.index);

      const sharpFrame = isCueEventFrame(simulation, frame);
      let prevMap: Map<number, BodyState> | undefined;
      let nextMap: Map<number, BodyState> | undefined;
      let shutterDt = 0;
      if (blurCfg.enabled && !sharpFrame && blurCfg.shutterAngle > 0 && drawables.length > 0) {
        const halfExposure = (blurCfg.shutterAngle / 360) * 0.5;
        const tPrev = clamp(frame - halfExposure, 0, simulation.duration);
        const tNext = clamp(frame + halfExposure, 0, simulation.duration);
        shutterDt = tNext - tPrev;
        if (shutterDt > 1e-4) {
          prevMap = indexByBody(simulation.at(tPrev));
          nextMap = indexByBody(simulation.at(tNext));
        }
      }

      ctx.save();
      if (hasShake) {
        const [px, py] = shakeCfg.pivot;
        ctx.translate(px + shake.x, py + shake.y);
        if (shake.angle !== 0) ctx.rotate(shake.angle);
        ctx.translate(-px, -py);
      }
      if (cam) {
        ctx.translate(cam.x, cam.y);
        ctx.scale(cam.zoom, cam.zoom);
        ctx.translate(-cam.x, -cam.y);
      }

      if (shadowCfg.enabled) {
        drawShadowLayer(ctx, drawables, frame);
      }

      let cursor = 0;
      while (cursor < drawables.length && drawables[cursor].layer < 0) {
        const entry = drawables[cursor++];
        drawEntryWithBlur(
          ctx,
          entry,
          prevMap?.get(entry.body.index),
          nextMap?.get(entry.body.index),
          shutterDt,
          sharpFrame,
          simulation.hits,
          frame,
        );
      }

      const ropes = simulation.ropesAt(frame);
      if (ropes.length > 0) {
        drawRopes(ctx, ropes, options.sprites);
      }

      while (cursor < drawables.length) {
        const entry = drawables[cursor++];
        drawEntryWithBlur(
          ctx,
          entry,
          prevMap?.get(entry.body.index),
          nextMap?.get(entry.body.index),
          shutterDt,
          sharpFrame,
          simulation.hits,
          frame,
        );
      }

      if (debrisCfg.enabled) {
        const resolveColors =
          explicitDebrisDust && explicitDebrisCrumb
            ? undefined
            : (hit: Simulation['hits'][number]) => {
                const match =
                  bodySprites.get(hit.a) ?? bodySprites.get(hit.b) ?? shardSpriteFallback;
                if (!match) return undefined;
                const rgb = sampleSpriteRgb(match.id, match.image, ctx.canvas);
                if (!rgb) return undefined;
                return {
                  dust: explicitDebrisDust
                    ? debrisCfg.dustColor
                    : ([
                        Math.round(lerp(rgb[0], 232, 0.28)),
                        Math.round(lerp(rgb[1], 226, 0.28)),
                        Math.round(lerp(rgb[2], 214, 0.28)),
                      ] as const),
                  crumb: explicitDebrisCrumb
                    ? debrisCfg.crumbColor
                    : ([
                        Math.round(rgb[0] * 0.68),
                        Math.round(rgb[1] * 0.66),
                        Math.round(rgb[2] * 0.63),
                      ] as const),
                };
              };
        drawImpactDebris(ctx, simulation.hits, options.floor, frame, debrisCfg, resolveColors);
      }

      ctx.restore();
    },
  };
}
