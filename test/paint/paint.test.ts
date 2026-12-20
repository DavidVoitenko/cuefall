import { describe, expect, it } from 'vitest';
import {
  rect,
  solve,
  type BodyState,
  type Rig,
  type Simulation,
  type SpriteRef,
  type Vec2,
} from '../../src/core';
import { computeShadows, presetLights } from '../../src/light';
import {
  cameraShake,
  createPainter,
  hitsToCsv,
  type LayeredBodyState,
  type PaintContext2D,
} from '../../src/paint';

interface FakeSprite extends ImageBitmap {
  readonly tag: string;
}

function makeSprite(tag: string, width: number, height: number): FakeSprite {
  return { tag, width, height, close() {} };
}

interface DrawImageOp {
  readonly op: 'drawImage';
  readonly tag: string;
  readonly alpha: number;
  readonly args: number[];
}

interface GenericOp {
  readonly op: string;
  readonly args?: readonly (number | string)[];
}

type Op = DrawImageOp | GenericOp;

class FakeContext implements PaintContext2D {
  readonly ops: Op[] = [];
  saveCount = 0;
  restoreCount = 0;
  depth = 0;
  minDepth = 0;

  fillStyle: string | CanvasGradient | CanvasPattern = '#000';
  strokeStyle: string | CanvasGradient | CanvasPattern = '#000';
  lineWidth = 1;
  lineCap: CanvasLineCap = 'butt';
  lineJoin: CanvasLineJoin = 'miter';
  globalAlpha = 1;
  globalCompositeOperation: GlobalCompositeOperation = 'source-over';

  private readonly alphaStack: number[] = [];
  private readonly compStack: GlobalCompositeOperation[] = [];

  save(): void {
    this.saveCount++;
    this.depth++;
    this.alphaStack.push(this.globalAlpha);
    this.compStack.push(this.globalCompositeOperation);
    this.ops.push({ op: 'save' });
  }

  restore(): void {
    this.restoreCount++;
    this.depth--;
    if (this.depth < this.minDepth) this.minDepth = this.depth;
    this.globalAlpha = this.alphaStack.pop() ?? 1;
    this.globalCompositeOperation = this.compStack.pop() ?? 'source-over';
    this.ops.push({ op: 'restore' });
  }

  translate(x: number, y: number): void {
    this.ops.push({ op: 'translate', args: [round(x), round(y)] });
  }

  rotate(angle: number): void {
    this.ops.push({ op: 'rotate', args: [round(angle)] });
  }

  scale(x: number, y: number): void {
    this.ops.push({ op: 'scale', args: [round(x), round(y)] });
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.ops.push({
      op: 'transform',
      args: [round(a), round(b), round(c), round(d), round(e), round(f)],
    });
  }

  beginPath(): void {
    this.ops.push({ op: 'beginPath' });
  }

  closePath(): void {
    this.ops.push({ op: 'closePath' });
  }

  moveTo(x: number, y: number): void {
    this.ops.push({ op: 'moveTo', args: [round(x), round(y)] });
  }

  lineTo(x: number, y: number): void {
    this.ops.push({ op: 'lineTo', args: [round(x), round(y)] });
  }

  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void {
    this.ops.push({
      op: 'arc',
      args: [round(x), round(y), round(radius), round(startAngle), round(endAngle)],
    });
  }

  clip(): void {
    this.ops.push({ op: 'clip' });
  }

  fill(): void {
    this.ops.push({
      op: 'fill',
      args: [
        typeof this.fillStyle === 'string' ? this.fillStyle : 'gradient',
        round(this.globalAlpha),
      ],
    });
  }

  stroke(): void {
    this.ops.push({
      op: 'stroke',
      args: [
        typeof this.strokeStyle === 'string' ? this.strokeStyle : 'gradient',
        round(this.lineWidth),
      ],
    });
  }

  drawImage(
    image: CanvasImageSource,
    a: number,
    b: number,
    c: number,
    d: number,
    e?: number,
    f?: number,
    g?: number,
    h?: number,
  ): void {
    const tag = 'tag' in image && typeof image.tag === 'string' ? image.tag : 'unknown';
    const raw =
      e !== undefined && f !== undefined && g !== undefined && h !== undefined
        ? [a, b, c, d, e, f, g, h]
        : [a, b, c, d];
    this.ops.push({ op: 'drawImage', tag, alpha: round(this.globalAlpha), args: raw.map(round) });
  }

  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradient {
    this.ops.push({
      op: 'createRadialGradient',
      args: [round(x0), round(y0), round(r0), round(x1), round(y1), round(r1)],
    });
    return { addColorStop() {} };
  }

  drawnTags(): string[] {
    return this.drawImageOps().map((entry) => entry.tag);
  }

  drawImageOps(): DrawImageOp[] {
    return this.ops.filter((entry): entry is DrawImageOp => entry.op === 'drawImage');
  }
}

interface ColorStop {
  offset: number;
  rgba: [number, number, number, number];
}

class SoftwareGradient implements CanvasGradient {
  readonly stops: ColorStop[] = [];
  addColorStop(offset: number, color: string): void {
    this.stops.push({ offset, rgba: parseCssColor(color) });
    this.stops.sort((a, b) => a.offset - b.offset);
  }
  sample(t: number): [number, number, number, number] {
    if (this.stops.length === 0) return [0, 0, 0, 0];
    if (t <= this.stops[0].offset) return this.stops[0].rgba;
    const last = this.stops[this.stops.length - 1];
    if (t >= last.offset) return last.rgba;
    for (let i = 0; i + 1 < this.stops.length; i++) {
      const a = this.stops[i];
      const b = this.stops[i + 1];
      if (t >= a.offset && t <= b.offset) {
        const u = (t - a.offset) / Math.max(1e-6, b.offset - a.offset);
        return [
          a.rgba[0] + (b.rgba[0] - a.rgba[0]) * u,
          a.rgba[1] + (b.rgba[1] - a.rgba[1]) * u,
          a.rgba[2] + (b.rgba[2] - a.rgba[2]) * u,
          a.rgba[3] + (b.rgba[3] - a.rgba[3]) * u,
        ];
      }
    }
    return last.rgba;
  }
}

function parseCssColor(css: string): [number, number, number, number] {
  if (css.startsWith('#')) {
    const hex = css.slice(1);
    const v = hex.length === 3 ? hex.replace(/(.)/g, '$1$1') : hex;
    return [
      parseInt(v.slice(0, 2), 16),
      parseInt(v.slice(2, 4), 16),
      parseInt(v.slice(4, 6), 16),
      1,
    ];
  }
  const m = css.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
}

type Mat2D = [number, number, number, number, number, number];

function mulMat(m: Mat2D, n: Mat2D): Mat2D {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** Minimal software-rasterized canvas for pixel-accurate compositing tests in Node. */
class RasterCanvas implements ImageBitmap {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  private ctx: RasterContext | null = null;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8ClampedArray(width * height * 4);
  }

  getContext(kind: '2d'): RasterContext | null {
    if (kind !== '2d') return null;
    if (!this.ctx) this.ctx = new RasterContext(this);
    return this.ctx;
  }

  fillSolid(r: number, g: number, b: number, a: number): void {
    for (let i = 0; i < this.pixels.length; i += 4) {
      this.pixels[i] = r;
      this.pixels[i + 1] = g;
      this.pixels[i + 2] = b;
      this.pixels[i + 3] = a;
    }
  }

  alphaAt(x: number, y: number): number {
    const idx = (Math.floor(y) * this.width + Math.floor(x)) * 4 + 3;
    return (this.pixels[idx] ?? 0) / 255;
  }

  maxAlpha(): number {
    let best = 0;
    for (let i = 3; i < this.pixels.length; i += 4) {
      if (this.pixels[i] > best) best = this.pixels[i];
    }
    return best / 255;
  }

  close(): void {}
}

class RasterContext implements PaintContext2D {
  readonly canvas: RasterCanvas;
  fillStyle: string | CanvasGradient | CanvasPattern = '#000';
  strokeStyle: string | CanvasGradient | CanvasPattern = '#000';
  lineWidth = 1;
  lineCap: CanvasLineCap = 'butt';
  lineJoin: CanvasLineJoin = 'miter';
  globalAlpha = 1;
  globalCompositeOperation: GlobalCompositeOperation = 'source-over';

  private mat: Mat2D = [1, 0, 0, 1, 0, 0];
  private readonly stack: { mat: Mat2D; alpha: number; comp: GlobalCompositeOperation }[] = [];
  private lastArc: { x: number; y: number; r: number } | null = null;

  constructor(canvas: RasterCanvas) {
    this.canvas = canvas;
  }

  save(): void {
    this.stack.push({
      mat: [...this.mat],
      alpha: this.globalAlpha,
      comp: this.globalCompositeOperation,
    });
  }

  restore(): void {
    const prev = this.stack.pop();
    if (!prev) return;
    this.mat = prev.mat;
    this.globalAlpha = prev.alpha;
    this.globalCompositeOperation = prev.comp;
  }

  translate(x: number, y: number): void {
    this.mat = mulMat(this.mat, [1, 0, 0, 1, x, y]);
  }

  scale(x: number, y: number): void {
    this.mat = mulMat(this.mat, [x, 0, 0, y, 0, 0]);
  }

  rotate(angle: number): void {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    this.mat = mulMat(this.mat, [c, s, -s, c, 0, 0]);
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.mat = mulMat(this.mat, [a, b, c, d, e, f]);
  }

  beginPath(): void {
    this.lastArc = null;
  }
  closePath(): void {}
  moveTo(_x: number, _y: number): void {}
  lineTo(_x: number, _y: number): void {}
  clip(): void {}
  stroke(): void {}

  arc(x: number, y: number, radius: number, _s: number, _e: number): void {
    this.lastArc = { x, y, r: radius };
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.canvas.width, Math.ceil(x + w));
    const y1 = Math.min(this.canvas.height, Math.ceil(y + h));
    const px = this.canvas.pixels;
    for (let py = y0; py < y1; py++) {
      for (let rx = x0; rx < x1; rx++) {
        const idx = (py * this.canvas.width + rx) * 4;
        px[idx] = px[idx + 1] = px[idx + 2] = px[idx + 3] = 0;
      }
    }
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const rgba =
      typeof this.fillStyle === 'string'
        ? parseCssColor(this.fillStyle)
        : ([0, 0, 0, 1] as [number, number, number, number]);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.canvas.width, Math.ceil(x + w));
    const y1 = Math.min(this.canvas.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let rx = x0; rx < x1; rx++) {
        this.blendPixel(rx, py, rgba[0], rgba[1], rgba[2], rgba[3] * this.globalAlpha);
      }
    }
  }

  fill(): void {
    if (!this.lastArc) return;
    const { x: cx, y: cy, r: rad } = this.lastArc;
    const [a, b, c, d, e, f] = this.mat;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-8) return;
    const corners: Vec2[] = [
      [cx - rad, cy - rad],
      [cx + rad, cy - rad],
      [cx + rad, cy + rad],
      [cx - rad, cy + rad],
    ];
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const [lx, ly] of corners) {
      const sx = a * lx + c * ly + e;
      const sy = b * lx + d * ly + f;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }
    const x0 = Math.max(0, Math.floor(minX));
    const y0 = Math.max(0, Math.floor(minY));
    const x1 = Math.min(this.canvas.width, Math.ceil(maxX));
    const y1 = Math.min(this.canvas.height, Math.ceil(maxY));
    const grad = this.fillStyle instanceof SoftwareGradient ? this.fillStyle : null;
    const solid = typeof this.fillStyle === 'string' ? parseCssColor(this.fillStyle) : null;

    for (let py = y0; py < y1; py++) {
      for (let rx = x0; rx < x1; rx++) {
        const dx = rx + 0.5 - e;
        const dy = py + 0.5 - f;
        const lx = (d * dx - c * dy) / det;
        const ly = (-b * dx + a * dy) / det;
        const dist = Math.hypot(lx - cx, ly - cy);
        if (dist > rad) continue;
        const rgba = grad ? grad.sample(dist / rad) : (solid ?? [0, 0, 0, 1]);
        this.blendPixel(rx, py, rgba[0], rgba[1], rgba[2], rgba[3] * this.globalAlpha);
      }
    }
  }

  drawImage(
    image: CanvasImageSource,
    a: number,
    b: number,
    c: number,
    d: number,
    e?: number,
    f?: number,
    g?: number,
    h?: number,
  ): void {
    if (!(image instanceof RasterCanvas)) return;
    const hasSrc = e !== undefined && f !== undefined && g !== undefined && h !== undefined;
    const sx = hasSrc ? a : 0;
    const sy = hasSrc ? b : 0;
    const sw = hasSrc ? c : image.width;
    const sh = hasSrc ? d : image.height;
    const dx = hasSrc ? e : a;
    const dy = hasSrc ? f : b;
    const dw = hasSrc ? g : c;
    const dh = hasSrc ? h : d;
    if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;

    const [ma, mb, mc, md, me, mf] = this.mat;
    const det = ma * md - mb * mc;
    if (Math.abs(det) < 1e-8) return;
    const corners: Vec2[] = [
      [dx, dy],
      [dx + dw, dy],
      [dx + dw, dy + dh],
      [dx, dy + dh],
    ];
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const [lx, ly] of corners) {
      const wx = ma * lx + mc * ly + me;
      const wy = mb * lx + md * ly + mf;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }
    const x0 = Math.max(0, Math.floor(minX));
    const y0 = Math.max(0, Math.floor(minY));
    const x1 = Math.min(this.canvas.width, Math.ceil(maxX));
    const y1 = Math.min(this.canvas.height, Math.ceil(maxY));

    for (let py = y0; py < y1; py++) {
      for (let rx = x0; rx < x1; rx++) {
        const vx = rx + 0.5 - me;
        const vy = py + 0.5 - mf;
        const lx = (md * vx - mc * vy) / det;
        const ly = (-mb * vx + ma * vy) / det;
        const u = (lx - dx) / dw;
        const v = (ly - dy) / dh;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const ix = Math.min(image.width - 1, Math.max(0, Math.floor(sx + u * sw)));
        const iy = Math.min(image.height - 1, Math.max(0, Math.floor(sy + v * sh)));
        const sIdx = (iy * image.width + ix) * 4;
        const sa = (image.pixels[sIdx + 3] / 255) * this.globalAlpha;
        if (sa <= 0) continue;
        this.blendPixel(
          rx,
          py,
          image.pixels[sIdx],
          image.pixels[sIdx + 1],
          image.pixels[sIdx + 2],
          sa,
        );
      }
    }
  }

  createRadialGradient(): CanvasGradient {
    return new SoftwareGradient();
  }

  getImageData(sx: number, sy: number, sw: number, sh: number): ImageData {
    const out = new Uint8ClampedArray(sw * sh * 4);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const srcX = sx + x;
        const srcY = sy + y;
        if (srcX < 0 || srcY < 0 || srcX >= this.canvas.width || srcY >= this.canvas.height)
          continue;
        const sIdx = (srcY * this.canvas.width + srcX) * 4;
        const dIdx = (y * sw + x) * 4;
        out[dIdx] = this.canvas.pixels[sIdx];
        out[dIdx + 1] = this.canvas.pixels[sIdx + 1];
        out[dIdx + 2] = this.canvas.pixels[sIdx + 2];
        out[dIdx + 3] = this.canvas.pixels[sIdx + 3];
      }
    }
    return { width: sw, height: sh, data: out, colorSpace: 'srgb' };
  }

  putImageData(imageData: ImageData, dx: number, dy: number): void {
    for (let y = 0; y < imageData.height; y++) {
      for (let x = 0; x < imageData.width; x++) {
        const dstX = dx + x;
        const dstY = dy + y;
        if (dstX < 0 || dstY < 0 || dstX >= this.canvas.width || dstY >= this.canvas.height)
          continue;
        const sIdx = (y * imageData.width + x) * 4;
        const dIdx = (dstY * this.canvas.width + dstX) * 4;
        this.canvas.pixels[dIdx] = imageData.data[sIdx];
        this.canvas.pixels[dIdx + 1] = imageData.data[sIdx + 1];
        this.canvas.pixels[dIdx + 2] = imageData.data[sIdx + 2];
        this.canvas.pixels[dIdx + 3] = imageData.data[sIdx + 3];
      }
    }
  }

  private blendPixel(x: number, y: number, sr: number, sg: number, sb: number, sa: number): void {
    const idx = (y * this.canvas.width + x) * 4;
    const px = this.canvas.pixels;
    const dr = px[idx] / 255;
    const dg = px[idx + 1] / 255;
    const db = px[idx + 2] / 255;
    const da = px[idx + 3] / 255;
    const nr = sr / 255;
    const ng = sg / 255;
    const nb = sb / 255;
    const mode = this.globalCompositeOperation;

    if (mode === 'destination-out') {
      px[idx + 3] = Math.round(Math.max(0, da * (1 - sa)) * 255);
      return;
    }
    if (mode === 'lighter') {
      const outA = Math.min(1, da + sa);
      if (outA <= 0) {
        px[idx + 3] = 0;
        return;
      }
      px[idx] = Math.round((Math.min(1, dr * da + nr * sa) / outA) * 255);
      px[idx + 1] = Math.round((Math.min(1, dg * da + ng * sa) / outA) * 255);
      px[idx + 2] = Math.round((Math.min(1, db * da + nb * sa) / outA) * 255);
      px[idx + 3] = Math.round(outA * 255);
      return;
    }
    if (mode === 'lighten') {
      const outA = sa + da * (1 - sa);
      if (outA <= 0) return;
      const mix = (dc: number, sc: number) =>
        ((1 - sa) * da * dc + (1 - da) * sa * sc + sa * da * Math.max(dc, sc)) / outA;
      px[idx] = Math.round(mix(dr, nr) * 255);
      px[idx + 1] = Math.round(mix(dg, ng) * 255);
      px[idx + 2] = Math.round(mix(db, nb) * 255);
      px[idx + 3] = Math.round(outA * 255);
      return;
    }
    const outA = sa + da * (1 - sa);
    if (outA <= 0) {
      px[idx + 3] = 0;
      return;
    }
    px[idx] = Math.round(((nr * sa + dr * da * (1 - sa)) / outA) * 255);
    px[idx + 1] = Math.round(((ng * sa + dg * da * (1 - sa)) / outA) * 255);
    px[idx + 2] = Math.round(((nb * sa + db * da * (1 - sa)) / outA) * 255);
    px[idx + 3] = Math.round(outA * 255);
  }
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function makeMockSim(opts: {
  duration?: number;
  at: (frame: number) => LayeredBodyState[];
  ropesAt?: (frame: number) => { width: number; sprite?: SpriteRef; points: Vec2[] }[];
  hits?: Simulation['hits'];
  landed?: Record<string, number>;
}): Simulation {
  return {
    duration: opts.duration ?? 60,
    at: opts.at as (frame: number) => BodyState[],
    ropesAt: opts.ropesAt ?? (() => []),
    hits: opts.hits ?? [],
    landed: opts.landed ?? {},
    stretch: 1,
  };
}

describe('createPainter', () => {
  it('keeps save/restore strictly balanced and paints deterministically in any frame order', () => {
    const sprites = {
      crate: makeSprite('crate', 120, 120),
      slab: makeSprite('slab', 200, 140),
      chain: makeSprite('chain', 320, 48),
    };
    const sim = makeMockSim({
      at: (f) => [
        {
          index: 0,
          name: 'fast',
          x: 400 + f * 30,
          y: 780,
          angle: f * 0.12,
          visible: true,
          layer: 1,
          sprite: { id: 'crate', width: 120, height: 120, flip: true },
        },
        {
          index: 1,
          name: 'shard',
          x: 920,
          y: 860,
          angle: 0.35,
          visible: true,
          layer: 2,
          sprite: {
            id: 'slab',
            width: 200,
            height: 140,
            clip: [
              [-40, -30],
              [50, -10],
              [20, 45],
              [-35, 30],
            ],
          },
        },
      ],
      ropesAt: () => [
        {
          width: 28,
          sprite: { id: 'chain', width: 320, height: 48 },
          points: [
            [960, 40],
            [960, 420],
          ],
        },
      ],
      hits: [{ frame: 20, a: 'crate', b: 'floor', x: 960, y: 940, impulse: 64, speed: 34 }],
    });

    const painter = createPainter({ sprites, floor: 946, lights: presetLights('studio') });
    const render = (f: number) => {
      const ctx = new FakeContext();
      painter.draw(ctx, sim, f);
      expect(ctx.saveCount).toBeGreaterThan(0);
      expect(ctx.saveCount).toBe(ctx.restoreCount);
      expect(ctx.depth).toBe(0);
      expect(ctx.minDepth).toBe(0);
      return JSON.stringify(ctx.ops);
    };

    const forward = new Map([0, 19, 20, 24, 45].map((f) => [f, render(f)]));
    for (const f of [45, 20, 0, 24, 19, 20]) {
      expect(render(f)).toBe(forward.get(f));
    }
  });

  it('draws bodies in ascending layer order with index tie-breaking', () => {
    const sprites = {
      back: makeSprite('back', 80, 80),
      midA: makeSprite('midA', 80, 80),
      midB: makeSprite('midB', 80, 80),
      front: makeSprite('front', 80, 80),
    };
    const sim = makeMockSim({
      at: () => [
        {
          index: 0,
          name: 'front',
          x: 600,
          y: 800,
          angle: 0,
          visible: true,
          layer: 3,
          sprite: { id: 'front', width: 80, height: 80 },
        },
        {
          index: 1,
          name: 'midB',
          x: 600,
          y: 800,
          angle: 0,
          visible: true,
          layer: 1,
          sprite: { id: 'midB', width: 80, height: 80 },
        },
        {
          index: 2,
          name: 'back',
          x: 600,
          y: 800,
          angle: 0,
          visible: true,
          layer: -2,
          sprite: { id: 'back', width: 80, height: 80 },
        },
        {
          index: 0,
          name: 'midA',
          x: 600,
          y: 800,
          angle: 0,
          visible: true,
          layer: 1,
          sprite: { id: 'midA', width: 80, height: 80 },
        },
      ],
    });
    const painter = createPainter({
      sprites,
      floor: 946,
      shadow: false,
      motionBlur: false,
      shake: false,
      debris: false,
    });
    const ctx = new FakeContext();
    painter.draw(ctx, sim, 10);
    expect(ctx.drawnTags()).toEqual(['back', 'midA', 'midB', 'front']);
  });

  it('accumulates motion blur with solid core opacity >= 0.98, skips below 6 px/frame, and stays sharp on impact frames', () => {
    const block = new RasterCanvas(80, 60);
    block.fillSolid(180, 64, 42, 255);

    const fastSim = makeMockSim({
      at: (f) => [
        {
          index: 0,
          name: 'weight',
          x: 60 + f * 36,
          y: 60,
          angle: 0,
          visible: true,
          sprite: { id: 'weight', width: 80, height: 60 },
        },
      ],
    });
    const painter = createPainter({
      sprites: { weight: block },
      floor: 200,
      shadow: false,
      shake: false,
      debris: false,
    });

    const stage = new RasterCanvas(260, 120);
    const rctx = stage.getContext('2d')!;
    painter.draw(rctx, fastSim, 2);

    // Core covered by all copies is solidly opaque; smeared leading edge is partially transparent.
    expect(stage.alphaAt(132, 60)).toBeGreaterThanOrEqual(0.98);
    expect(stage.alphaAt(176, 60)).toBeGreaterThan(0.05);
    expect(stage.alphaAt(176, 60)).toBeLessThan(0.9);

    // Below 6 px/frame displacement: no blur, sharp edge right at x + 40.
    const slowSim = makeMockSim({
      at: (f) => [
        {
          index: 0,
          name: 'weight',
          x: 60 + f * 5,
          y: 60,
          angle: 0,
          visible: true,
          sprite: { id: 'weight', width: 80, height: 60 },
        },
      ],
    });
    const slowCtx = new FakeContext();
    painter.draw(slowCtx, slowSim, 5);
    expect(slowCtx.drawImageOps()).toHaveLength(1);
    expect(slowCtx.drawImageOps()[0].alpha).toBe(1);

    // On an impact / cue event frame: fast object stays crisp and unblurred.
    const impactSim = makeMockSim({
      at: (f) => [
        {
          index: 0,
          name: 'weight',
          x: 60 + f * 40,
          y: 60,
          angle: 0,
          visible: true,
          sprite: { id: 'weight', width: 80, height: 60 },
        },
      ],
      landed: { hit: 10 },
      hits: [{ frame: 10, a: 'weight', b: 'floor', x: 460, y: 200, impulse: 55 }],
    });
    const impactCtx = new FakeContext();
    painter.draw(impactCtx, impactSim, 10);
    expect(impactCtx.drawImageOps()).toHaveLength(1);
    expect(impactCtx.drawImageOps()[0].alpha).toBe(1);
  });

  it('caps combined floor shadows at 0.45 across 60 overlapping bodies and fades ceiling shadows away', () => {
    const emptySprite = new RasterCanvas(40, 40);
    const lights = presetLights('studio', 0, { width: 400, height: 300, floorY: 240 });

    const singleSim = makeMockSim({
      at: () => [
        {
          index: 0,
          name: 'coin-0',
          x: 200,
          y: 220,
          angle: 0,
          visible: true,
          sprite: { id: 'coin', width: 40, height: 40 },
        },
      ],
    });
    const sixtySim = makeMockSim({
      at: () =>
        Array.from({ length: 60 }, (_, i) => ({
          index: i,
          name: `coin-${i}`,
          x: 200,
          y: 220,
          angle: 0,
          visible: true,
          sprite: { id: 'coin', width: 40, height: 40 },
        })),
    });

    const painter = createPainter({
      sprites: { coin: emptySprite },
      floor: 240,
      lights,
      shadow: { opacity: 1, surface: 'concrete' },
      motionBlur: false,
      shake: false,
      debris: false,
    });

    const singleCanvas = new RasterCanvas(400, 300);
    painter.draw(singleCanvas.getContext('2d')!, singleSim, 0);
    const sixtyCanvas = new RasterCanvas(400, 300);
    painter.draw(sixtyCanvas.getContext('2d')!, sixtySim, 0);

    const maxSingle = singleCanvas.maxAlpha();
    const maxSixty = sixtyCanvas.maxAlpha();
    expect(maxSingle).toBeGreaterThan(0.15);
    expect(maxSixty).toBeLessThanOrEqual(0.45);
    expect(Math.abs(maxSixty - maxSingle)).toBeLessThanOrEqual(0.01);

    // Height progression: elevated shadows lighten and widen; ceiling-hung objects cast almost nothing.
    const stageLights = presetLights('studio', 0);
    const grounded = computeShadows({
      x: 960,
      floorY: 946,
      width: 160,
      height: 160,
      elevation: 0,
      lights: stageLights,
    });
    const midAir = computeShadows({
      x: 960,
      floorY: 946,
      width: 160,
      height: 160,
      elevation: 220,
      lights: stageLights,
    });
    const ceiling = computeShadows({
      x: 960,
      floorY: 946,
      width: 160,
      height: 160,
      elevation: 720,
      lights: stageLights,
    });

    expect(midAir.casts[0].opacity).toBeLessThan(grounded.casts[0].opacity);
    expect(midAir.casts[0].rx).toBeGreaterThan(grounded.casts[0].rx);
    expect(midAir.casts[0].ry).toBeGreaterThan(grounded.casts[0].ry);
    const ceilingMax = Math.max(
      ceiling.contact?.opacity ?? 0,
      ...ceiling.casts.map((c) => c.opacity),
      0,
    );
    expect(ceilingMax).toBeLessThan(0.02);
  });

  it('extrudes shard thickness 6-10 px down-right with directional lit and dark fracture bevels', () => {
    const sprites = { slab: makeSprite('slab', 300, 300) };
    const sim = makeMockSim({
      at: () => [
        {
          index: 0,
          name: 'shard-0',
          x: 700,
          y: 720,
          angle: 0,
          visible: true,
          sprite: {
            id: 'slab',
            width: 300,
            height: 300,
            clip: [
              [-40, -40],
              [40, -40],
              [40, 40],
              [-40, 40],
            ],
          },
        },
      ],
    });
    const litColor = 'rgba(255,250,240,0.85)';
    const painter = createPainter({
      sprites,
      floor: 946,
      lights: [{ x: 100, y: 100, height: 400, color: [255, 245, 230], power: 1, radius: 3000 }],
      shadow: false,
      motionBlur: false,
      shake: false,
      debris: false,
      shardEdgeColor: litColor,
    });
    const ctx = new FakeContext();
    painter.draw(ctx, sim, 0);

    // First polygon fill is the extruded chunk offset down-right by 6..10 px.
    const firstMove = ctx.ops.find((op) => op.op === 'moveTo');
    expect(firstMove?.args).toBeDefined();
    const dx = Number(firstMove!.args![0]) - -40;
    const dy = Number(firstMove!.args![1]) - -40;
    expect(dx).toBeGreaterThan(0);
    expect(dy).toBeGreaterThan(0);
    const shift = Math.hypot(dx, dy);
    expect(shift).toBeGreaterThanOrEqual(6);
    expect(shift).toBeLessThanOrEqual(10);

    // Two lit edges (top & left) get the bright bevel, two opposite edges (bottom & right) get dark bevels.
    const strokes = ctx.ops.filter((op) => op.op === 'stroke');
    const litStrokes = strokes.filter((op) => op.args?.[0] === litColor);
    const darkStrokes = strokes.filter((op) => op.args?.[0] !== litColor);
    expect(litStrokes).toHaveLength(2);
    expect(darkStrokes).toHaveLength(2);
  });

  it('emits 20-30 settling material-tinted dust puffs and falling crumbs on stone impact', () => {
    const sim = makeMockSim({
      at: () => [],
      hits: [{ frame: 10, a: 'stone-slab', b: 'floor', x: 960, y: 940, impulse: 72, speed: 30 }],
    });
    const painter = createPainter({
      sprites: {},
      floor: 946,
      shadow: false,
      motionBlur: false,
      shake: false,
    });

    const sampleDust = (f: number) => {
      const ctx = new FakeContext();
      painter.draw(ctx, sim, f);
      const grads = ctx.ops.filter((op) => op.op === 'createRadialGradient');
      const avgY =
        grads.reduce((acc, g) => acc + Number(g.args?.[1] ?? 0), 0) / Math.max(1, grads.length);
      return { count: grads.length, avgY, fills: ctx.ops.filter((op) => op.op === 'fill').length };
    };

    const early = sampleDust(18);
    const settled = sampleDust(38);
    expect(early.count).toBeGreaterThanOrEqual(20);
    expect(early.count).toBeLessThanOrEqual(30);
    // Dust billows up early and settles downward toward the floor later.
    expect(settled.avgY).toBeGreaterThan(early.avgY + 8);
    // Crumbs add extra polygon fills beyond the dust puffs.
    expect(early.fills).toBeGreaterThan(early.count + 15);
  });

  it('applies static and per-frame camera zoom around a focal point', () => {
    const sprites = { box: makeSprite('box', 60, 60) };
    const sim = makeMockSim({
      at: () => [
        {
          index: 0,
          name: 'box',
          x: 960,
          y: 540,
          angle: 0,
          visible: true,
          sprite: { id: 'box', width: 60, height: 60 },
        },
      ],
    });

    const staticPainter = createPainter({
      sprites,
      floor: 946,
      shadow: false,
      motionBlur: false,
      shake: false,
      debris: false,
      camera: { zoom: 1.75, x: 1120, y: 680 },
    });
    const ctx1 = new FakeContext();
    staticPainter.draw(ctx1, sim, 0);
    expect(
      ctx1.ops.some((op) => op.op === 'translate' && op.args?.[0] === 1120 && op.args?.[1] === 680),
    ).toBe(true);
    expect(
      ctx1.ops.some((op) => op.op === 'scale' && op.args?.[0] === 1.75 && op.args?.[1] === 1.75),
    ).toBe(true);
    expect(
      ctx1.ops.some(
        (op) => op.op === 'translate' && op.args?.[0] === -1120 && op.args?.[1] === -680,
      ),
    ).toBe(true);

    const dynamicPainter = createPainter({
      sprites,
      floor: 946,
      shadow: false,
      motionBlur: false,
      shake: false,
      debris: false,
      camera: (f) => ({ zoom: 1 + f * 0.1, x: 800, y: 500 }),
    });
    const ctx2 = new FakeContext();
    dynamicPainter.draw(ctx2, sim, 5);
    expect(
      ctx2.ops.some((op) => op.op === 'scale' && op.args?.[0] === 1.5 && op.args?.[1] === 1.5),
    ).toBe(true);
  });

  it('draws procedural metallic chain links alternating flat ovals and edge-on bars with highlights and no fill', () => {
    const sim = makeMockSim({
      at: () => [],
      ropesAt: () => [
        {
          width: 30,
          points: [
            [500, 100],
            [500, 340],
          ],
        },
      ],
    });
    const painter = createPainter({
      sprites: {},
      floor: 946,
      shadow: false,
      motionBlur: false,
      shake: false,
      debris: false,
    });
    const ctx = new FakeContext();
    painter.draw(ctx, sim, 0);

    // Zero fills (no white interior fill), alternating oval arcs and edge-on segments, plus specular highlights.
    expect(ctx.ops.filter((op) => op.op === 'fill')).toHaveLength(0);
    expect(ctx.ops.filter((op) => op.op === 'arc').length).toBeGreaterThanOrEqual(6);
    expect(ctx.ops.filter((op) => op.op === 'moveTo').length).toBeGreaterThanOrEqual(4);
    const strokes = ctx.ops.filter((op) => op.op === 'stroke');
    expect(strokes.some((s) => String(s.args?.[0]).startsWith('rgba(232,238,246'))).toBe(true);
    expect(strokes.some((s) => String(s.args?.[0]).startsWith('rgba(242,246,252'))).toBe(true);
  });

  it('integrates with solve() for camera shake, stone debris, and hitsToCsv export', () => {
    const dropRig: Rig = {
      name: 'stone-drop',
      variants: () => [260, 420, 600],
      build(stage, ctx, dropHeight) {
        stage.world.add({
          name: 'floor',
          outline: rect(1800, 80),
          x: ctx.width / 2,
          y: ctx.floor + 40,
          fixed: true,
          material: 'stone',
        });
        stage.world.add({
          name: 'block',
          outline: rect(120, 120),
          x: ctx.width / 2,
          y: ctx.floor - 60 - dropHeight,
          material: 'stone',
          sprite: { id: 'block', width: 120, height: 120 },
        });
        stage.events.hit = stage.world.firstContact('block', 'floor');
      },
    };

    const sim = solve({ rig: dropRig, cues: { hit: 32 }, duration: 90 });
    const painter = createPainter({
      sprites: { block: makeSprite('block', 120, 120) },
      floor: 946,
    });

    expect(cameraShake(sim.hits, 10)).toEqual({ x: 0, y: 0, angle: 0 });
    const impactFrame = Math.ceil(sim.landed.hit) + 1;
    expect(
      Math.hypot(painter.shakeAt(sim, impactFrame).x, painter.shakeAt(sim, impactFrame).y),
    ).toBeGreaterThan(0);

    const csv = hitsToCsv(sim, 30);
    const lines = csv.split('\n');
    expect(lines[0]).toBe('frame,time_sec,timecode,a,b,x,y,impulse,speed');
    expect(lines.length).toBeGreaterThan(1);
    expect(() => hitsToCsv(sim, 0)).toThrow(RangeError);
  });
});
