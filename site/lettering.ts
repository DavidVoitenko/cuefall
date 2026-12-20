import { clamp, type SpriteSource } from '../src';
import { createScratchSurface, type Scratch2D } from './backdrop';

export interface CarvedSlabOptions {
  readonly text: string;
  readonly width: number;
  readonly height: number;
  readonly base?: SpriteSource;
  readonly refCanvas?: object;
}

function hashNoise(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function drawRotatedStoneFace(
  ctx: Scratch2D,
  base: SpriteSource | undefined,
  w: number,
  h: number,
): void {
  if (base && base.width > 0 && base.height > 0) {
    // Rotate the landscape stone block 90 deg so the grain runs cleanly down a tall monolith.
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(Math.PI * 0.5);
    const scale = Math.max(h / base.width, w / base.height) * 1.04;
    const dw = base.width * scale;
    const dh = base.height * scale;
    ctx.drawImage(base, -dw * 0.5, -dh * 0.5, dw, dh);
    ctx.restore();

    // Warm studio directional shading from upper-left key light.
    const sheen = ctx.createLinearGradient(0, 0, w, h);
    sheen.addColorStop(0, 'rgba(255, 248, 232, 0.16)');
    sheen.addColorStop(0.55, 'rgba(255, 244, 224, 0)');
    sheen.addColorStop(1, 'rgba(34, 26, 18, 0.20)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, w, h);
    return;
  }

  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#ddd0b6');
  grad.addColorStop(0.52, '#c5b495');
  grad.addColorStop(1, '#9f8d6f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 42; i++) {
    const y = hashNoise(i * 7 + 3) * h;
    const bandH = 3 + hashNoise(i * 11 + 5) * 14;
    const bright = i % 2 === 0;
    ctx.fillStyle = bright ? 'rgba(250, 242, 226, 0.08)' : 'rgba(72, 58, 42, 0.08)';
    ctx.fillRect(0, y, w, bandH);
  }
}

function drawSlabChamfer(ctx: Scratch2D, w: number, h: number): void {
  const b = Math.max(6, Math.round(Math.min(w, h) * 0.02));
  ctx.fillStyle = 'rgba(255, 248, 234, 0.34)';
  ctx.fillRect(0, 0, w, b);
  ctx.fillRect(0, 0, b, h);

  ctx.fillStyle = 'rgba(38, 28, 18, 0.36)';
  ctx.fillRect(0, h - b, w, b);
  ctx.fillRect(w - b, 0, b, h);

  const inset = Math.round(Math.min(w, h) * 0.06);
  ctx.strokeStyle = 'rgba(66, 54, 40, 0.26)';
  ctx.lineWidth = 2;
  ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);

  ctx.strokeStyle = 'rgba(255, 248, 232, 0.24)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(inset + 2, inset + 2, w - inset * 2 - 4, h - inset * 2 - 4);
}

function drawTrackedText(
  ctx: Scratch2D,
  text: string,
  centerX: number,
  centerY: number,
  tracking: number,
  mode: 'fill' | 'stroke',
): void {
  const chars = [...text];
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((sum, cw) => sum + cw, 0) + tracking * Math.max(0, chars.length - 1);
  let cursor = centerX - total * 0.5;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < chars.length; i++) {
    if (mode === 'fill') {
      ctx.fillText(chars[i], cursor, centerY);
    } else {
      ctx.strokeText(chars[i], cursor, centerY);
    }
    cursor += widths[i] + tracking;
  }
}

function paintInnerCutShadow(
  target: Scratch2D,
  text: string,
  w: number,
  h: number,
  cx: number,
  cy: number,
  font: string,
  tracking: number,
  dx: number,
  dy: number,
  color: string,
  refCanvas?: object,
): void {
  const mask = createScratchSurface(w, h, refCanvas);
  if (!mask) return;
  const mctx = mask.ctx;
  mctx.font = font;
  mctx.fillStyle = '#000';
  drawTrackedText(mctx, text, cx, cy, tracking, 'fill');

  // Subtract a shifted cutout so only the upper-left interior wall inside each letter remains.
  mctx.globalCompositeOperation = 'destination-out';
  drawTrackedText(mctx, text, cx + dx, cy + dy, tracking, 'fill');

  mctx.globalCompositeOperation = 'source-in';
  mctx.fillStyle = color;
  mctx.fillRect(0, 0, w, h);

  target.drawImage(mask.canvas, 0, 0, w, h);
}

/**
 * Renders a tall carved limestone slab with V-cut serif lettering and recessed interior shadows
 * so every shattered Voronoi shard carries authentic chiseled relief.
 */
export function makeCarvedSlabSprite(options: CarvedSlabOptions): SpriteSource | undefined {
  const { text, width: w, height: h, base, refCanvas } = options;
  const surf = createScratchSurface(w, h, refCanvas);
  if (!surf) return base;
  const { ctx } = surf;

  drawRotatedStoneFace(ctx, base, w, h);
  drawSlabChamfer(ctx, w, h);

  const fontSize = Math.round(w * 0.31);
  const tracking = Math.round(fontSize * 0.06);
  const font = `700 ${fontSize}px "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Georgia, "Times New Roman", serif`;
  const cx = w * 0.5;
  const cy = h * 0.52;

  ctx.save();
  ctx.font = font;

  // Lower-right catchlight along the sunlit lip of the carved groove.
  ctx.fillStyle = 'rgba(255, 248, 232, 0.64)';
  drawTrackedText(ctx, text, cx + 2.6, cy + 3.0, tracking, 'fill');

  // Recessed stone floor inside each letter.
  ctx.fillStyle = 'rgba(98, 82, 62, 0.88)';
  drawTrackedText(ctx, text, cx, cy, tracking, 'fill');

  // Two-pass interior V-cut shadow anchored strictly inside the letter silhouettes.
  paintInnerCutShadow(
    ctx,
    text,
    w,
    h,
    cx,
    cy,
    font,
    tracking,
    6.5,
    7.5,
    'rgba(32, 23, 14, 0.72)',
    refCanvas,
  );
  paintInnerCutShadow(
    ctx,
    text,
    w,
    h,
    cx,
    cy,
    font,
    tracking,
    3.0,
    3.6,
    'rgba(18, 12, 7, 0.85)',
    refCanvas,
  );

  // Subtle carved rim outline so thin serifs remain razor sharp after fracturing.
  ctx.strokeStyle = 'rgba(38, 28, 18, 0.44)';
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'miter';
  drawTrackedText(ctx, text, cx, cy, tracking, 'stroke');

  // Fine mineral grain across the carved zone so lettering integrates into the rock.
  for (let i = 0; i < 90; i++) {
    const px = cx + (hashNoise(i * 13 + 1) - 0.5) * w * 0.82;
    const py = cy + (hashNoise(i * 17 + 2) - 0.5) * fontSize * 1.1;
    const r = 0.8 + hashNoise(i * 19 + 3) * 1.6;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(248, 238, 218, 0.14)' : 'rgba(34, 26, 18, 0.16)';
    ctx.fillRect(px, py, r, r);
  }
  ctx.restore();

  return surf.canvas;
}

/**
 * Produces an upright architectural concrete domino monolith cropped without stretching
 * from the square concrete slab prop, with crisp edge bevels.
 */
export function makeConcreteSlabSprite(
  base: SpriteSource | undefined,
  width: number,
  height: number,
  refCanvas?: object,
): SpriteSource | undefined {
  const w = Math.max(24, Math.round(width));
  const h = Math.max(64, Math.round(height));
  const surf = createScratchSurface(w, h, refCanvas);
  if (!surf) return base;
  const { ctx } = surf;

  if (base && base.width > 0 && base.height > 0) {
    const scale = Math.max(w / base.width, h / base.height) * 1.05;
    const dw = base.width * scale;
    const dh = base.height * scale;
    ctx.drawImage(base, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
  } else {
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#c8c6c0');
    grad.addColorStop(0.55, '#adaaa2');
    grad.addColorStop(1, '#848179');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  // Directional side shading so each monolith reads with solid thickness against mustard/green paper.
  const side = ctx.createLinearGradient(0, 0, w, 0);
  side.addColorStop(0, 'rgba(255, 252, 246, 0.24)');
  side.addColorStop(0.3, 'rgba(255, 252, 246, 0.04)');
  side.addColorStop(0.8, 'rgba(28, 28, 30, 0.14)');
  side.addColorStop(1, 'rgba(20, 20, 22, 0.34)');
  ctx.fillStyle = side;
  ctx.fillRect(0, 0, w, h);

  const bevel = clamp(Math.round(w * 0.05), 2, 6);
  ctx.fillStyle = 'rgba(255, 252, 246, 0.32)';
  ctx.fillRect(0, 0, w, bevel);
  ctx.fillRect(0, 0, bevel, h);
  ctx.fillStyle = 'rgba(26, 26, 28, 0.38)';
  ctx.fillRect(0, h - bevel, w, bevel);
  ctx.fillRect(w - bevel, 0, bevel, h);

  return surf.canvas;
}
