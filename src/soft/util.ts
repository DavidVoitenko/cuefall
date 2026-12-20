export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type RGB = readonly [number, number, number];

export const PI = 3.141592653589793;
export const TAU = 6.283185307179586;

export function clamp(value: number, min = 0, max = 1): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/** Cross-platform deterministic [sin, cos]: 8x angle reduction, Taylor series, 3x doubling. */
export function sincos(angle: number): Vec2 {
  const a = angle - TAU * Math.round(angle / TAU);
  const x = a * 0.125;
  const q = x * x;
  let s = x * (1 - (q / 6) * (1 - (q / 20) * (1 - q / 42)));
  let c = 1 - (q / 2) * (1 - (q / 12) * (1 - (q / 30) * (1 - q / 56)));
  for (let i = 0; i < 3; i++) {
    const nextS = 2 * s * c;
    c = 1 - 2 * s * s;
    s = nextS;
  }
  return [s, c];
}

/** Deterministic integer hash returning a value in [0, 1). */
export function hash01(n: number, seed = 0): number {
  let x = Math.imul(Math.round(n * 16) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(seed + 11, 0xc2b2ae35);
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d);
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39);
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}

/** Smooth deterministic 2D lattice value noise in [-1, 1]. */
export function valueNoise(x: number, y: number, seed: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = smoothstep(x - i);
  const v = smoothstep(y - j);
  const sample = (a: number, b: number) => hash01(a * 57 + b * 131, seed) * 2 - 1;
  const top = sample(i, j) * (1 - u) + sample(i + 1, j) * u;
  const bot = sample(i, j + 1) * (1 - u) + sample(i + 1, j + 1) * u;
  return top * (1 - v) + bot * v;
}

export function normalize3(v: Vec3): Vec3 {
  const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function parseColor(color: string | RGB): RGB {
  if (typeof color !== 'string') return [color[0], color[1], color[2]];
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r + g + b)) return [r, g, b];
    } else {
      const n = parseInt(hex.slice(0, 6), 16);
      if (!Number.isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
  }
  const match = trimmed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
  return [160, 160, 160];
}

export function rgba(rgb: RGB, alpha: number, shade = 1): string {
  const r = Math.round(clamp(rgb[0] * shade, 0, 255));
  const g = Math.round(clamp(rgb[1] * shade, 0, 255));
  const b = Math.round(clamp(rgb[2] * shade, 0, 255));
  return `rgba(${r},${g},${b},${clamp(alpha, 0, 1)})`;
}

export interface BufferSurface {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

export function createBufferSurface(width: number, height: number): BufferSurface | null {
  const w = Math.max(1, Math.ceil(width));
  const h = Math.max(1, Math.ceil(height));
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    return ctx ? { canvas, ctx } : null;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    return ctx ? { canvas, ctx } : null;
  }
  return null;
}
