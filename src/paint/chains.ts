import { PI, hypot2, lerp } from '../core/math';
import type { SpriteRef, Vec2 } from '../core/types';
import type { PaintContext2D, SpriteSource } from './types';

interface RopeRenderItem {
  readonly width: number;
  readonly sprite?: SpriteRef;
  readonly points: readonly Vec2[];
}

interface LinkSample {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}

function samplePolyline(points: readonly Vec2[], pitch: number): LinkSample[] {
  const out: LinkSample[] = [];
  if (points.length < 2 || pitch <= 0) return out;

  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const d = hypot2(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
    lengths.push(d);
    total += d;
  }
  if (total < 0.5) return out;

  const count = Math.max(2, Math.ceil(total / pitch) + 1);
  let seg = 0;
  let segStart = 0;

  for (let k = 0; k < count; k++) {
    const target = (k / (count - 1)) * total;
    while (seg + 1 < lengths.length && segStart + lengths[seg] < target) {
      segStart += lengths[seg];
      seg++;
    }
    const len = lengths[seg];
    const p0 = points[seg];
    const p1 = points[seg + 1];
    const u = len > 1e-6 ? (target - segStart) / len : 0;
    out.push({
      index: k,
      x: lerp(p0[0], p1[0], u),
      y: lerp(p0[1], p1[1], u),
      angle: Math.atan2(p1[1] - p0[1], p1[0] - p0[0]),
    });
  }
  return out;
}

function drawSpriteChain(
  ctx: PaintContext2D,
  img: SpriteSource,
  samples: readonly LinkSample[],
  width: number,
): void {
  const aspect = img.width / Math.max(1, img.height);
  const isStrip = aspect >= 1.5;

  // Draw face-on links behind edge-on links so adjacent links visibly interlock.
  for (const parity of [0, 1]) {
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      if (sample.index % 2 !== parity) continue;

      ctx.save();
      ctx.translate(sample.x, sample.y);
      ctx.rotate(sample.angle);

      if (isStrip) {
        const pairSpan = Math.min(img.width, img.height * 1.63);
        const pairCount = Math.max(1, Math.floor(img.width / pairSpan));
        const pairOffset = (Math.floor(sample.index / 2) % pairCount) * pairSpan;
        const sx = parity === 0 ? pairOffset : pairOffset + pairSpan * 0.52;
        const sw = Math.min(img.width - sx, pairSpan * (parity === 0 ? 0.86 : 0.72));
        const sy = parity === 0 ? 0 : img.height * 0.28;
        const sh = parity === 0 ? img.height : img.height * 0.44;
        const scale = width / Math.max(1, img.height);
        const dw = Math.max(2, sw * scale);
        const dh = Math.max(2, sh * scale);
        if (sw > 1 && sh > 1) {
          ctx.drawImage(img, sx, sy, sw, sh, -dw * 0.5, -dh * 0.5, dw, dh);
        }
      } else {
        const dw = width * 1.25;
        const dh = width * (parity === 0 ? 1 : 0.42);
        ctx.drawImage(img, -dw * 0.5, -dh * 0.5, dw, dh);
      }
      ctx.restore();
    }
  }
}

function steelStroke(
  ctx: PaintContext2D,
  y0: number,
  y1: number,
  fallback: string,
): string | CanvasGradient {
  if (!ctx.createLinearGradient) return fallback;
  const grad = ctx.createLinearGradient(0, y0, 0, y1);
  grad.addColorStop(0, 'rgb(190,196,204)');
  grad.addColorStop(0.36, 'rgb(118,124,134)');
  grad.addColorStop(0.76, 'rgb(52,56,62)');
  grad.addColorStop(1, 'rgb(96,102,110)');
  return grad;
}

function drawProceduralChain(
  ctx: PaintContext2D,
  samples: readonly LinkSample[],
  width: number,
): void {
  const linkLen = Math.max(10, width * 1.38);
  const outerRy = Math.max(3, width * 0.44);
  const straight = Math.max(1, linkLen * 0.5 - outerRy);
  const bar = Math.max(2.2, width * 0.24);
  const edgeHalf = linkLen * 0.44;

  // Alternate hollow face-on ovals (parity 0) and steel edge-on spines (parity 1), never filled.
  for (const parity of [0, 1]) {
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      if (sample.index % 2 !== parity) continue;

      ctx.save();
      ctx.translate(sample.x, sample.y);
      ctx.rotate(sample.angle);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (parity === 0) {
        ctx.beginPath();
        ctx.arc(-straight, 0, outerRy, PI * 0.5, PI * 1.5);
        ctx.arc(straight, 0, outerRy, -PI * 0.5, PI * 0.5);
        ctx.closePath();

        ctx.strokeStyle = 'rgb(28,31,36)';
        ctx.lineWidth = bar + 2.2;
        ctx.stroke();

        ctx.strokeStyle = steelStroke(ctx, -outerRy, outerRy, 'rgb(116,122,132)');
        ctx.lineWidth = bar;
        ctx.stroke();

        const rimR = Math.max(1.5, outerRy - bar * 0.14);
        ctx.beginPath();
        ctx.arc(-straight, -bar * 0.12, rimR, PI * 0.9, PI * 1.5);
        ctx.lineTo(straight, -rimR - bar * 0.12);
        ctx.strokeStyle = 'rgba(232,238,246,0.78)';
        ctx.lineWidth = Math.max(1.1, bar * 0.28);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(-edgeHalf, 0);
        ctx.lineTo(edgeHalf, 0);

        ctx.strokeStyle = 'rgb(24,26,30)';
        ctx.lineWidth = bar * 1.38 + 2;
        ctx.stroke();

        ctx.strokeStyle = steelStroke(ctx, -bar * 0.65, bar * 0.65, 'rgb(134,140,150)');
        ctx.lineWidth = bar * 1.12;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(-edgeHalf * 0.72, -bar * 0.24);
        ctx.lineTo(edgeHalf * 0.72, -bar * 0.24);
        ctx.strokeStyle = 'rgba(242,246,252,0.86)';
        ctx.lineWidth = Math.max(1.1, bar * 0.3);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}

/** Draws all active chains/ropes along their polyline control points. */
export function drawRopes(
  ctx: PaintContext2D,
  ropes: readonly RopeRenderItem[],
  sprites: Readonly<Record<string, SpriteSource>>,
): void {
  for (let i = 0; i < ropes.length; i++) {
    const rope = ropes[i];
    if (rope.points.length < 2) continue;

    const width = Math.max(4, rope.width);
    const pitch = Math.max(4, width * 0.72);
    const samples = samplePolyline(rope.points, pitch);
    if (samples.length === 0) continue;

    const img = rope.sprite ? sprites[rope.sprite.id] : undefined;
    if (img) {
      drawSpriteChain(ctx, img, samples, width);
    } else {
      drawProceduralChain(ctx, samples, width);
    }
  }
}
