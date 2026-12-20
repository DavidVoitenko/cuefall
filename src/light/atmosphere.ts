import { effectivePower, hash01 } from './lights';
import { clamp, makeImageData, type Light, type Rgb } from './types';

export type DrawContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface NeighborBox {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Left and right side colors in 0..255 RGB. */
  edgeColors: readonly [Rgb, Rgb];
  opacity?: number;
}

export interface TargetBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Turns saturated neighboring props into short-range colored bounce lights
 * so nearby objects bleed subtle color onto each other's flanks.
 */
export function neighborBounceLights(
  target: TargetBox,
  neighbors: readonly NeighborBox[],
): Light[] {
  const lights: Light[] = [];
  const targetMid = target.x + target.width * 0.5;

  for (const nb of neighbors) {
    if ((nb.opacity ?? 1) < 0.6) {
      continue;
    }
    const onRight = nb.x + nb.width * 0.5 > targetMid;
    const gap = Math.max(0, onRight ? nb.x - target.x - target.width : target.x - nb.x - nb.width);
    const sideColor = nb.edgeColors[onRight ? 0 : 1];
    const maxC = Math.max(sideColor[0], sideColor[1], sideColor[2], 1);
    const saturation = 1 - Math.min(sideColor[0], sideColor[1], sideColor[2]) / maxC;
    const falloff = clamp(1 - gap / (0.7 * Math.min(nb.width, target.width) + 60), 0, 1);
    const heightRatio = clamp(nb.height / Math.max(1, target.height), 0.3, 1);
    const power = Math.round(8 * 2.6 * saturation * (maxC / 255) * falloff * heightRatio) / 8;
    if (power < 0.2) {
      continue;
    }
    lights.push({
      x: onRight
        ? Math.max(target.x + target.width * 0.98, nb.x) + 30
        : Math.min(target.x + target.width * 0.02, nb.x + nb.width) - 30,
      y: nb.y + nb.height * 0.55,
      height: 70,
      color: [
        Math.round((sideColor[0] / maxC) * 255),
        Math.round((sideColor[1] / maxC) * 255),
        Math.round((sideColor[2] / maxC) * 255),
      ],
      power,
      radius: 0.42 * Math.min(nb.height, target.height) + 50,
      sharpness: 8,
      tint: 0.5,
      shadow: 0,
    });
  }
  return lights;
}

/** Deterministic tileable film grain buffer (1.5 px correlated sensor grain). */
export function filmGrainTile(size = 256): ImageData {
  const n = Math.max(16, Math.round(size));
  const noise = new Float32Array(n * n);
  let state = 1234567;
  for (let i = 0; i < noise.length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    noise[i] = state / 0x80000000 - 0.5;
  }

  const out = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) {
    const nextY = ((y + 1) % n) * n;
    const row = y * n;
    for (let x = 0; x < n; x++) {
      const idx = row + x;
      const v = noise[idx] * 0.6 + (noise[row + ((x + 1) % n)] + noise[nextY + x]) * 0.35;
      const c = Math.round(clamp(128 + 110 * v, 0, 255));
      const p = idx * 4;
      out[p] = c;
      out[p + 1] = c;
      out[p + 2] = c;
      out[p + 3] = 255;
    }
  }
  return makeImageData(n, n, out);
}

/** Draws a soft light glow or floor light pool onto a 2D canvas. */
export function drawLightPool(
  ctx: DrawContext2D,
  light: Light,
  options: { frame?: number; floorY?: number; opacity?: number; mode?: 'glow' | 'floor' } = {},
): void {
  const power = effectivePower(light, options.frame ?? 0);
  const alpha = clamp(power * (options.opacity ?? 0.55), 0, 1);
  if (alpha < 0.01) {
    return;
  }
  const [r, g, b] = light.color;
  const isFloor = options.mode === 'floor';
  const cx = light.x;
  const cy = isFloor && options.floorY !== undefined ? options.floorY : light.y;
  const rx = Math.max(40, light.radius * (isFloor ? 0.9 : 0.65));
  const ry = isFloor ? rx * 0.24 : rx * 0.85;

  ctx.save();
  ctx.globalCompositeOperation = isFloor ? 'soft-light' : 'screen';
  ctx.globalAlpha *= alpha;
  ctx.translate(cx, cy);
  ctx.scale(rx, ry);

  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, `rgba(${r},${g},${b},0.9)`);
  grad.addColorStop(0.35, `rgba(${r},${g},${b},0.4)`);
  grad.addColorStop(0.75, `rgba(${r},${g},${b},0.06)`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export interface DustMotesOptions {
  frame: number;
  width: number;
  height: number;
  count?: number;
  color?: Rgb;
  opacity?: number;
  impacts?: readonly number[];
}

/** Draws deterministic floating dust motes that drift and bounce on impact frames. */
export function drawDustMotes(ctx: DrawContext2D, options: DustMotesOptions): void {
  const { frame, width, height } = options;
  const count = options.count ?? 60;
  const [r, g, b] = options.color ?? [255, 244, 214];
  const opacity = clamp(options.opacity ?? 1, 0, 1);
  if (opacity <= 0.01) {
    return;
  }

  let kick = 0;
  for (const hit of options.impacts ?? []) {
    if (frame >= hit) {
      const dt = frame - hit;
      kick += Math.sin(Math.min(1, dt / 9) * (Math.PI * 0.5)) * Math.exp(-dt / 34);
    }
  }

  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < count; i++) {
    const progress = (hash01(i * 5.1 + 1) + frame * 0.0011 * (0.5 + hash01(i + 3))) % 1;
    const x =
      (hash01(i * 3.3 + 7) + 0.03 * Math.sin(frame / 31 + i)) * width +
      Math.sin(frame / 26 + i) * 9 +
      kick * (hash01(i * 6 + 2) - 0.5) * 60;
    const y = progress * height - kick * 70 * hash01(i * 8 + 4);
    const bokeh = hash01(i * 9 + 5) > 0.86;
    const radius = bokeh ? 5 : 1.2 + hash01(i * 9 + 11) * 2.2;
    const twinkle = Math.sin(frame / (15 + 9 * hash01(i * 7 + 13)) + i * 2);
    const alpha =
      opacity *
      (0.18 + 0.82 * twinkle * twinkle) *
      clamp(progress * 8, 0, 1) *
      clamp((1 - progress) * 5, 0, 1) *
      (bokeh ? 0.35 : 1);
    if (alpha < 0.01) {
      continue;
    }

    const grad = ctx.createRadialGradient(x, y, 0, x, y, radius * 1.8);
    grad.addColorStop(0, `rgba(${r},${g},${b},${alpha.toFixed(3)})`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius * 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export interface SparksOptions {
  frame: number;
  x: number;
  y: number;
  mode?: 'fire' | 'burst' | 'weld' | 'glitter';
  startFrame?: number;
  endFrame?: number;
  count?: number;
  power?: number;
  floorY?: number;
  color?: Rgb;
  direction?: number;
  spread?: number;
}

/** Draws deterministic velocity-streaked sparks cooling from white-hot to ember orange. */
export function drawSparks(ctx: DrawContext2D, options: SparksOptions): void {
  const start = options.startFrame ?? 0;
  if (options.frame < start) {
    return;
  }
  const mode = options.mode ?? 'fire';
  const end = options.endFrame ?? 1e9;
  const count = options.count ?? (mode === 'fire' ? 70 : 110);
  const power = options.power ?? 1;
  const floorY = options.floorY ?? 1010;
  const dir = options.direction ?? 0;
  const spread = options.spread ?? 160;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';

  for (let i = 0; i < count; i++) {
    const a = hash01(i * 1.7 + 1);
    const b = hash01(i * 3.9 + 2);
    const e = hash01(i * 6.3 + 3);
    const life = mode === 'burst' ? 16 + 26 * b : mode === 'weld' ? 12 + 14 * b : 36 + 40 * b;

    let age: number;
    let seed = i;
    if (mode === 'burst') {
      age = options.frame - start;
    } else {
      const shifted = options.frame - start + Math.floor(e * life);
      age = shifted % life;
      const birth = options.frame - age;
      if (birth < start || birth > end) {
        continue;
      }
      seed = Math.floor(shifted / life) * 13 + i;
    }
    if (age > life) {
      continue;
    }

    const q = hash01(seed * 2.3 + 5);
    const h = hash01(seed * 4.7 + 9);
    const pos = (t: number): readonly [number, number] => {
      if (mode === 'burst') {
        const ang = -Math.PI * 0.5 + (a - 0.5) * 2.7 + dir;
        const v = (9 + 26 * e) * power;
        const px = options.x + Math.cos(ang) * v * t * Math.pow(0.955, t * 0.5);
        const py = options.y + Math.sin(ang) * v * t + 0.62 * t * t;
        return [
          px,
          py < floorY ? py : floorY - Math.abs(Math.sin((py - floorY) / 70)) * 26 * (1 - t / life),
        ];
      }
      if (mode === 'weld') {
        const ang = dir + (q - 0.5) * 1.1;
        const v = (14 + 22 * h) * power;
        const py = options.y + Math.sin(ang) * v * t + 0.9 * t * t;
        return [
          options.x + Math.cos(ang) * v * t,
          py < floorY ? py : floorY - ((py - floorY) % 30) * 0.4,
        ];
      }
      if (mode === 'glitter') {
        return [
          options.x + (q - 0.5) * spread * 4 + Math.sin(t / 9 + i) * 24,
          options.y - 260 + (4 + 5 * h) * power * t,
        ];
      }
      return [
        options.x +
          (q - 0.5) * spread +
          Math.sin(t / 7 + i) * 12 * (t / life) +
          ((h - 0.5) * 90 * t) / life,
        options.y - (4.5 + 6 * h) * power * t,
      ];
    };

    const p = age / life;
    const [x1, y1] = pos(age);
    const [x0, y0] = pos(Math.max(0, age - 1));
    const rgb: Rgb = options.color
      ? [
          Math.round(options.color[0] + (255 - options.color[0]) * 0.7 * clamp(1 - p * 2.2, 0, 1)),
          Math.round(options.color[1] + (255 - options.color[1]) * 0.7 * clamp(1 - p * 2.2, 0, 1)),
          Math.round(options.color[2] + (255 - options.color[2]) * 0.7 * clamp(1 - p * 2.2, 0, 1)),
        ]
      : p < 0.25
        ? [255, 246, 214]
        : p < 0.6
          ? [255, 196, 92]
          : [255, 104, 30];

    ctx.globalAlpha = Math.sqrt(Math.max(0, 1 - p));
    ctx.strokeStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.lineWidth = (1.6 + 2.8 * e * e) * (1 - 0.45 * p) * 1.7;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1 + 0.01, y1);
    ctx.stroke();
  }
  ctx.restore();
}
