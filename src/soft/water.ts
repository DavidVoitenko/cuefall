import {
  clamp,
  hash01,
  lerp,
  parseColor,
  PI,
  rgba,
  sincos,
  smoothstep,
  TAU,
  valueNoise,
  type RGB,
  type Vec2,
} from './util';

export type { RGB, Vec2 };

export interface WaterFloatDef {
  readonly name?: string;
  readonly x: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly radius?: number;
  readonly outline?: readonly Vec2[];
  /** Relative density where water = 1.0 (< 1 floats, > 1 sinks). */
  readonly density: number;
  readonly angle?: number;
  readonly vx?: number;
  readonly vy?: number;
  readonly spin?: number;
  readonly color?: string;
}

export interface WaterOptions {
  /** Tank width in pixels. */
  readonly width: number;
  /** Tank floor y coordinate in pixels. */
  readonly floor: number;
  /** Target resting water surface y coordinate in pixels (y down). */
  readonly level: number;
  /** Horizontal x position of the pour stream and wave origin. */
  readonly pourX?: number;
  /** Frame when pouring starts; omit or < 0 for no pour stream. */
  readonly pourAt?: number;
  /** Frame when the travelling wave fires; omit or < 0 for calm water. */
  readonly waveAt?: number;
  /** Bodies placed in or above the water. */
  readonly floats?: readonly WaterFloatDef[];
  /** Number of output frames to simulate (0 .. duration inclusive). */
  readonly duration: number;
  /** Optional starting water level if flooding from another height (defaults to level). */
  readonly startLevel?: number;
  /** Optional wave crest amplitude in pixels (default 120). */
  readonly waveHeight?: number;
}

export interface WaterSplash {
  readonly frame: number;
  readonly x: number;
  readonly y: number;
  readonly speed: number;
  readonly width: number;
}

export interface WaterFloatState {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly vx: number;
  readonly vy: number;
  readonly submerged: number;
  readonly density: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly outline: readonly Vec2[];
  readonly color: string;
}

export interface WaterFrame {
  readonly surface: Float32Array;
  readonly floats: readonly WaterFloatState[];
}

export interface WaterSimulation {
  readonly width: number;
  readonly floor: number;
  readonly level: number;
  readonly columns: number;
  readonly duration: number;
  readonly pourX: number;
  readonly pourAt: number;
  readonly pourEnd: number;
  readonly waveAt: number;
  readonly splashes: readonly WaterSplash[];
  surfaceAt(frame: number, x: number): number;
  volumeAt(frame: number): number;
  at(frame: number): WaterFrame;
}

export interface WaterPalette {
  readonly surface: string;
  readonly deep: string;
  readonly sheen: RGB;
  readonly stream: RGB;
}

export interface WaterDrawOptions {
  readonly palette?: 'water' | 'oil' | 'coffee' | 'gold' | 'crimson' | WaterPalette;
  readonly pourY?: number;
  readonly drawFloats?: boolean;
}

const GRAVITY = 2.1;
const SUBSTEPS = 6;
const PERSPECTIVE_DEPTH = 28;

const PALETTES: Record<string, WaterPalette> = {
  water: {
    surface: 'rgb(148,214,212)',
    deep: 'rgb(34,98,116)',
    sheen: [214, 246, 250],
    stream: [184, 232, 238],
  },
  oil: {
    surface: 'rgb(74,58,46)',
    deep: 'rgb(16,11,8)',
    sheen: [255, 214, 150],
    stream: [56, 42, 32],
  },
  coffee: {
    surface: 'rgb(150,98,60)',
    deep: 'rgb(62,32,16)',
    sheen: [255, 226, 190],
    stream: [120, 74, 42],
  },
  gold: {
    surface: 'rgb(255,206,104)',
    deep: 'rgb(176,104,18)',
    sheen: [255, 246, 200],
    stream: [248, 196, 86],
  },
  crimson: {
    surface: 'rgb(214,70,74)',
    deep: 'rgb(96,8,18)',
    sheen: [255, 200, 200],
    stream: [194, 48, 56],
  },
};

interface SimFloat {
  name: string;
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  spin: number;
  submerged: number;
  density: number;
  area: number;
  invMass: number;
  invInertia: number;
  width: number;
  height: number;
  radius: number;
  outline: Vec2[];
  color: string;
}

function makeCirclePoly(radius: number): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < 12; i++) {
    const [s, c] = sincos((i / 12) * TAU);
    pts.push([c * radius, s * radius]);
  }
  return pts;
}

function polygonMoments(poly: readonly Vec2[]): {
  area: number;
  inertia: number;
  cx: number;
  cy: number;
} {
  let area = 0;
  let cx = 0;
  let cy = 0;
  let inertia = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const z = p[0] * q[1] - q[0] * p[1];
    area += z * 0.5;
    cx += ((p[0] + q[0]) * z) / 6;
    cy += ((p[1] + q[1]) * z) / 6;
    inertia +=
      (z * (p[0] * p[0] + p[0] * q[0] + q[0] * q[0] + p[1] * p[1] + p[1] * q[1] + q[1] * q[1])) /
      12;
  }
  const absArea = Math.max(1, Math.abs(area));
  const ox = area ? cx / area : 0;
  const oy = area ? cy / area : 0;
  const centeredI = Math.max(absArea * 10, Math.abs(inertia) - absArea * (ox * ox + oy * oy));
  return { area: absArea, inertia: centeredI, cx: ox, cy: oy };
}

function createSimFloat(def: WaterFloatDef, index: number, defaultY: number): SimFloat {
  let raw: Vec2[];
  let radius = 0;
  let width = def.width ?? 84;
  let height = def.height ?? 56;
  if (def.outline && def.outline.length >= 3) {
    raw = def.outline.map(([x, y]) => [x, y]);
    let minX = 1e9;
    let maxX = -1e9;
    let minY = 1e9;
    let maxY = -1e9;
    for (const [x, y] of raw) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    width = maxX - minX;
    height = maxY - minY;
  } else if (def.radius && def.radius > 0) {
    radius = def.radius;
    width = radius * 2;
    height = radius * 2;
    raw = makeCirclePoly(radius);
  } else {
    raw = [
      [-width * 0.5, -height * 0.5],
      [width * 0.5, -height * 0.5],
      [width * 0.5, height * 0.5],
      [-width * 0.5, height * 0.5],
    ];
  }
  const moments = polygonMoments(raw);
  const outline: Vec2[] = raw.map(([x, y]) => [x - moments.cx, y - moments.cy]);
  const density = Math.max(0.05, def.density);
  const mass = moments.area * density;
  const color = def.color ?? (density < 1 ? '#c88c4b' : '#4a5562');
  return {
    name: def.name ?? `float_${index}`,
    x: def.x,
    y: def.y ?? defaultY,
    angle: def.angle ?? 0,
    vx: def.vx ?? 0,
    vy: def.vy ?? 0,
    spin: def.spin ?? 0,
    submerged: 0,
    density,
    area: moments.area,
    invMass: 1 / mass,
    invInertia: 1 / (moments.inertia * density),
    width,
    height,
    radius,
    outline,
    color,
  };
}

function worldPolygon(body: SimFloat): { poly: Vec2[]; minX: number; maxX: number; maxY: number } {
  const [sa, ca] = sincos(body.angle);
  const poly: Vec2[] = [];
  let minX = 1e9;
  let maxX = -1e9;
  let maxY = -1e9;
  for (let i = 0; i < body.outline.length; i++) {
    const [lx, ly] = body.outline[i];
    const wx = body.x + lx * ca - ly * sa;
    const wy = body.y + lx * sa + ly * ca;
    poly.push([wx, wy]);
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  }
  return { poly, minX, maxX, maxY };
}

/** Clip world polygon below the water surface segment (xa, ya) -> (xb, yb). */
function submergedSlice(
  poly: readonly Vec2[],
  ya: number,
  yb: number,
  xa: number,
  xb: number,
): { area: number; x: number; y: number } {
  const slope = xb > xa ? (yb - ya) / (xb - xa) : 0;
  const depthOf = (p: Vec2) => p[1] - (ya + (p[0] - xa) * slope);
  const clipped: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const dp = depthOf(p);
    const dq = depthOf(q);
    if (dp >= 0) clipped.push(p);
    if (dp >= 0 !== dq >= 0) {
      const u = dp / (dp - dq);
      clipped.push([p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u]);
    }
  }
  if (clipped.length < 3) return { area: 0, x: 0, y: 0 };
  let s = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < clipped.length; i++) {
    const p = clipped[i];
    const q = clipped[(i + 1) % clipped.length];
    const z = p[0] * q[1] - q[0] * p[1];
    s += z * 0.5;
    cx += ((p[0] + q[0]) * z) / 6;
    cy += ((p[1] + q[1]) * z) / 6;
  }
  return Math.abs(s) < 1e-2 ? { area: 0, x: 0, y: 0 } : { area: Math.abs(s), x: cx / s, y: cy / s };
}

function sampleSurface(surface: ArrayLike<number>, width: number, x: number): number {
  const last = surface.length - 1;
  const u = clamp((x / width) * last, 0, last);
  const i = Math.min(Math.floor(u), last - 1);
  return lerp(surface[i], surface[i + 1], u - i);
}

/** Remove trapezoidal-weighted mean so discrete tank volume remains exact. */
function zeroTrapezoidalMean(arr: Float64Array): void {
  const n = arr.length;
  let sum = 0.5 * (arr[0] + arr[n - 1]);
  for (let i = 1; i < n - 1; i++) sum += arr[i];
  const mean = sum / (n - 1);
  for (let i = 0; i < n; i++) arr[i] -= mean;
}

function clampDisplacementsConservingVolume(H: Float64Array, maxDown: number): void {
  const n = H.length;
  for (let pass = 0; pass < 2; pass++) {
    let deficit = 0;
    let freeWeight = 0;
    for (let i = 0; i < n; i++) {
      const w = i === 0 || i === n - 1 ? 0.5 : 1;
      if (H[i] > maxDown) {
        deficit += (H[i] - maxDown) * w;
        H[i] = maxDown;
      } else {
        freeWeight += w;
      }
    }
    if (deficit <= 1e-9 || freeWeight <= 0) break;
    const shift = deficit / freeWeight;
    for (let i = 0; i < n; i++) {
      if (H[i] < maxDown) H[i] += shift;
    }
  }
}

export function simulateWater(options: WaterOptions): WaterSimulation {
  const width = Math.max(80, options.width);
  const floor = options.floor;
  const level = options.level;
  const startLevel = options.startLevel ?? level;
  const duration = Math.max(1, Math.round(options.duration));
  const pourX = clamp(options.pourX ?? width * 0.2, 24, width - 24);
  const pourAt = options.pourAt ?? -1;
  const waveAt = options.waveAt ?? -1;
  const pourEnd =
    pourAt >= 0
      ? Math.min(duration, Math.max(pourAt + 42, (waveAt >= 0 ? waveAt : pourAt) + 32))
      : -1;
  const waveHeight = options.waveHeight ?? Math.min(130, Math.max(30, (floor - level) * 0.42));

  const cols = Math.max(48, Math.min(240, Math.round(width / 9)));
  const dx = width / (cols - 1);
  const dt = 1 / SUBSTEPS;
  const waveSpeed = Math.min(28, (0.55 * dx) / dt);
  const c2 = (waveSpeed / dx) * (waveSpeed / dx);
  const waveDir = pourX <= width * 0.5 ? 1 : -1;

  const H = new Float64Array(cols);
  const V = new Float64Array(cols);
  const forceH = new Float64Array(cols);
  const forceV = new Float64Array(cols);
  const acc = new Float64Array(cols);
  const bodies = (options.floats ?? []).map((def, i) => createSimFloat(def, i, level - 80));
  const splashes: WaterSplash[] = [];
  const surfaces: Float32Array[] = [];
  const floatFrames: WaterFloatState[][] = [];

  const baseLevelAt = (t: number): number => {
    if (startLevel === level || pourAt < 0) return level;
    const span = Math.max(1, pourEnd - pourAt);
    return lerp(startLevel, level, smoothstep((t - pourAt) / span));
  };

  const snapFloats = (): WaterFloatState[] =>
    bodies.map((b) => ({
      name: b.name,
      x: b.x,
      y: b.y,
      angle: b.angle,
      vx: b.vx,
      vy: b.vy,
      submerged: b.submerged,
      density: b.density,
      width: b.width,
      height: b.height,
      radius: b.radius,
      outline: b.outline,
      color: b.color,
    }));

  const currentSurface = new Float64Array(cols);
  for (let f = 0; f <= duration; f++) {
    const baseL = baseLevelAt(f);
    const snap = new Float32Array(cols);
    for (let i = 0; i < cols; i++) {
      const y = baseL + H[i];
      snap[i] = y;
      currentSurface[i] = y;
    }
    surfaces.push(snap);
    floatFrames.push(snapFloats());
    if (f === duration) break;

    for (let sub = 0; sub < SUBSTEPS; sub++) {
      const t = f + sub * dt;
      const base = baseLevelAt(t);
      for (let i = 0; i < cols; i++) {
        currentSurface[i] = base + H[i];
        forceH[i] = 0;
        forceV[i] = 0;
      }

      // Pour jet agitation (mean-subtracted so tank volume is conserved).
      if (pourAt >= 0 && t >= pourAt && t < pourEnd) {
        const radiusCols = Math.max(2, Math.round(46 / dx));
        const centerCol = Math.round(pourX / dx);
        const jetPulse = 0.7 + 0.3 * valueNoise(t * 0.9, 1.3, 17);
        for (let k = -radiusCols; k <= radiusCols; k++) {
          const i = centerCol + k;
          if (i < 0 || i >= cols) continue;
          const u = Math.abs(k) / (radiusCols + 1);
          const profile = 1 - u * u * 3 + u * u * u * 2;
          forceV[i] += 5.5 * jetPulse * (profile - 0.35) * dt;
        }
      }

      // Travelling wave surge starting on waveAt.
      if (waveAt >= 0 && t >= waveAt && t < waveAt + 4) {
        const sigma = clamp(width * 0.085, 42, 130);
        const amp = (waveHeight / 4) * dt;
        for (let i = 0; i < cols; i++) {
          const x = i * dx;
          const u = (x - pourX) / sigma;
          const u2 = u * u;
          const denom = 1 + u2 * (1 + u2);
          const bump = 1 / denom;
          const dBumpDu = (-2 * u * (1 + 2 * u2)) / (denom * denom);
          forceH[i] -= amp * bump;
          forceV[i] += (waveDir * waveSpeed * amp * dBumpDu) / sigma;
        }
      }

      // Floating & sinking bodies: Archimedes buoyancy, drag, and wave coupling.
      for (const b of bodies) {
        const { poly, minX, maxX } = worldPolygon(b);
        const ya = sampleSurface(currentSurface, width, minX);
        const yb = sampleSurface(currentSurface, width, maxX);
        const slice = submergedSlice(poly, ya, yb, minX, maxX);
        b.submerged = clamp(slice.area / b.area, 0, 1);

        // Gravity downward (+y).
        b.vy += GRAVITY * dt;

        if (slice.area > 0) {
          const buoyForce = GRAVITY * slice.area;
          const jy = -buoyForce * dt;
          b.vy += jy * b.invMass;
          b.spin += (slice.x - b.x) * jy * b.invInertia;

          const span = Math.max(32, maxX - minX);
          const slopeAccel = ((yb - ya) / span) * GRAVITY * 0.55 * b.submerged;
          const iMid = clamp(Math.round(b.x / dx), 1, cols - 2);
          const localSlope = (H[iMid + 1] - H[iMid - 1]) / (2 * dx);
          const waveDrift = -localSlope * waveSpeed * 0.14 * b.submerged;

          const dragX = 1 / (1 + dt * b.submerged * 0.22);
          const dragY = 1 / (1 + dt * b.submerged * (b.submerged < 0.95 ? 0.26 : 0.14));
          const dragW = 1 / (1 + dt * b.submerged * 0.2);
          b.vx = b.vx * dragX + (slopeAccel + waveDrift) * dt;
          b.vy *= dragY;
          b.spin *= dragW;

          if (b.submerged < 0.96) {
            const i0 = clamp(Math.floor(minX / dx), 0, cols - 1);
            const i1 = clamp(Math.ceil(maxX / dx), 0, cols - 1);
            const push = clamp(b.vy, -14, 24) * (1 - b.submerged) * 0.12 * dt;
            for (let i = i0; i <= i1; i++) forceV[i] += push;
            if (
              b.vy > 9 &&
              b.submerged < 0.55 &&
              !splashes.some((s) => t - s.frame < 12 && Math.abs(s.x - b.x) < 140)
            ) {
              splashes.push({
                frame: t,
                x: b.x,
                y: (ya + yb) * 0.5,
                speed: b.vy,
                width: maxX - minX,
              });
            }
          }
        }

        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.angle += b.spin * dt;

        // Floor and tank wall collisions.
        const post = worldPolygon(b);
        if (post.maxY > floor) {
          b.y -= post.maxY - floor;
          if (b.vy > 0) b.vy = -b.vy * 0.1;
          b.vx *= 0.86;
          b.spin *= 0.82;
        }
        if (post.minX < 0) {
          b.x += -post.minX;
          if (b.vx < 0) b.vx = -b.vx * 0.25;
        } else if (post.maxX > width) {
          b.x -= post.maxX - width;
          if (b.vx > 0) b.vx = -b.vx * 0.25;
        }
      }

      zeroTrapezoidalMean(forceH);
      zeroTrapezoidalMean(forceV);
      for (let i = 0; i < cols; i++) {
        H[i] += forceH[i];
        V[i] += forceV[i];
      }

      // Volume-conserving 1D shallow-water wave step with reflecting Neumann boundaries.
      acc[0] = 2 * c2 * (H[1] - H[0]) - H[0] * 0.004;
      for (let i = 1; i < cols - 1; i++) {
        acc[i] = c2 * (H[i - 1] + H[i + 1] - 2 * H[i]) - H[i] * 0.004;
      }
      acc[cols - 1] = 2 * c2 * (H[cols - 2] - H[cols - 1]) - H[cols - 1] * 0.004;

      const damp = 0.996;
      for (let i = 0; i < cols; i++) {
        V[i] = (V[i] + acc[i] * dt) * damp;
        H[i] += V[i] * dt;
      }
      zeroTrapezoidalMean(H);
      zeroTrapezoidalMean(V);
      clampDisplacementsConservingVolume(H, Math.max(4, floor - base - 2));

      // Wall splash when a tall crest slams into either tank wall.
      for (const edge of [0, cols - 1]) {
        if (-H[edge] > 42 && V[edge] > -2) {
          const wallX = edge === 0 ? 18 : width - 18;
          if (!splashes.some((s) => t - s.frame < 24 && Math.abs(s.x - wallX) < 120)) {
            splashes.push({ frame: t, x: wallX, y: base + H[edge], speed: 32, width: 110 });
          }
        }
      }
    }
  }

  const surfaceAt = (frame: number, x: number): number => {
    const u = clamp(frame, 0, surfaces.length - 1);
    const i = Math.min(Math.floor(u), surfaces.length - 1);
    const frac = u - i;
    const a = sampleSurface(surfaces[i], width, x);
    if (frac < 1e-4 || i + 1 >= surfaces.length) return a;
    return lerp(a, sampleSurface(surfaces[i + 1], width, x), frac);
  };

  const volumeAt = (frame: number): number => {
    const u = clamp(frame, 0, surfaces.length - 1);
    const i = Math.min(Math.floor(u), surfaces.length - 1);
    const frac = u - i;
    const a = surfaces[i];
    const b = i + 1 < surfaces.length ? surfaces[i + 1] : a;
    let sum =
      0.5 * (floor - lerp(a[0], b[0], frac) + (floor - lerp(a[cols - 1], b[cols - 1], frac)));
    for (let k = 1; k < cols - 1; k++) {
      sum += floor - lerp(a[k], b[k], frac);
    }
    return sum * dx;
  };

  return {
    width,
    floor,
    level,
    columns: cols,
    duration,
    pourX,
    pourAt,
    pourEnd,
    waveAt,
    splashes,
    surfaceAt,
    volumeAt,
    at(frame: number): WaterFrame {
      const u = clamp(frame, 0, surfaces.length - 1);
      const i = Math.min(Math.floor(u), surfaces.length - 1);
      const frac = u - i;
      if (frac < 1e-4 || i + 1 >= surfaces.length) {
        return { surface: surfaces[i], floats: floatFrames[i] };
      }
      const sa = surfaces[i];
      const sb = surfaces[i + 1];
      const surface = new Float32Array(cols);
      for (let k = 0; k < cols; k++) surface[k] = lerp(sa[k], sb[k], frac);
      const fa = floatFrames[i];
      const fb = floatFrames[i + 1];
      const floats = fa.map((a, idx) => {
        const b = fb[idx];
        return {
          ...a,
          x: lerp(a.x, b.x, frac),
          y: lerp(a.y, b.y, frac),
          angle: lerp(a.angle, b.angle, frac),
          vx: lerp(a.vx, b.vx, frac),
          vy: lerp(a.vy, b.vy, frac),
          submerged: lerp(a.submerged, b.submerged, frac),
        };
      });
      return { surface, floats };
    },
  };
}

function drawFoamPuff(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  alpha: number,
): void {
  if (alpha <= 0.015 || r < 0.8) return;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, `rgba(255,255,255,${alpha})`);
  grad.addColorStop(0.55, `rgba(248,254,255,${alpha * 0.65})`);
  grad.addColorStop(1, 'rgba(236,248,252,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

function drawSplashArcs(
  ctx: CanvasRenderingContext2D,
  splash: {
    x: number;
    y: number;
    count: number;
    speed: number;
    angleDeg: number;
    spreadDeg: number;
    width: number;
    seed: number;
    foam: number;
  },
  age: number,
  surfaceY: (x: number) => number,
): void {
  if (age < 0 || age > 44) return;
  const g = 1.25;
  const rad = PI / 180;
  for (let i = 0; i < splash.count; i++) {
    const r1 = hash01(i * 5 + 1, splash.seed);
    const r2 = hash01(i * 5 + 2, splash.seed);
    const r3 = hash01(i * 5 + 3, splash.seed);
    const r4 = hash01(i * 5 + 4, splash.seed);
    const [sa, ca] = sincos((splash.angleDeg + (r1 + r2 - 1) * splash.spreadDeg) * rad);
    const speed = splash.speed * (0.3 + r3 * r3 * 0.7);
    const vx = ca * speed;
    const vy = sa * speed;
    const x0 = splash.x + (r4 - 0.5) * splash.width;
    const x = x0 + vx * age * 0.96;
    const y = splash.y + vy * age + 0.5 * g * age * age;
    if (vy + g * age > 0 && y > surfaceY(x)) continue;
    const life = clamp((38 + 8 * r1 - age) / 14) * clamp(age / 1.5 + 0.3);
    const prevAge = Math.max(0, age - 0.9);
    ctx.strokeStyle = `rgba(244,252,255,${(0.32 + 0.48 * r2) * life})`;
    ctx.lineWidth = 0.8 + 3.2 * r3 * r3 * r3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0 + vx * prevAge * 0.96, splash.y + vy * prevAge + 0.5 * g * prevAge * prevAge);
    ctx.lineTo(x, y);
    ctx.stroke();
  }
  for (let i = 0; i < splash.foam; i++) {
    const r1 = hash01(i * 7 + 11, splash.seed);
    const r2 = hash01(i * 7 + 12, splash.seed);
    const r3 = hash01(i * 7 + 13, splash.seed);
    const [sa, ca] = sincos((splash.angleDeg + (r1 + r2 - 1) * splash.spreadDeg * 0.7) * rad);
    const speed = splash.speed * (0.15 + 0.55 * r3);
    const x = splash.x + (r2 - 0.5) * splash.width + ca * speed * age * 0.9;
    const y = splash.y + sa * speed * age + (g * age * age) / 2.3;
    if (sa * speed + g * age * 0.87 > 0 && y > surfaceY(x) + 8) continue;
    drawFoamPuff(
      ctx,
      x,
      y,
      (6 + 24 * r3 * r3) * (1 + age / 24),
      0.46 * clamp(1 - age / (16 + 18 * r1)) * clamp(age / 2 + 0.4),
    );
  }
}

function drawFloatBody(ctx: CanvasRenderingContext2D, body: WaterFloatState): void {
  const baseRgb = parseColor(body.color);
  ctx.save();
  ctx.translate(body.x, body.y);
  ctx.rotate(body.angle);
  ctx.beginPath();
  if (body.radius > 0) {
    ctx.arc(0, 0, body.radius, 0, TAU);
  } else {
    body.outline.forEach(([x, y], i) => {
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
  }
  const grad = ctx.createLinearGradient(0, -body.height * 0.5, 0, body.height * 0.5);
  grad.addColorStop(0, rgba(baseRgb, 1, 1.18));
  grad.addColorStop(0.55, rgba(baseRgb, 1, 0.95));
  grad.addColorStop(1, rgba(baseRgb, 1, 0.62));
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = rgba(baseRgb, 0.7, 0.45);
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function drawPourStream(
  ctx: CanvasRenderingContext2D,
  water: WaterSimulation,
  frame: number,
  pourY: number,
  palette: WaterPalette,
  surfaceY: (x: number) => number,
): void {
  const x0 = water.pourX;
  const hitY = Math.min(surfaceY(x0), water.floor);
  const progress = clamp((frame - water.pourAt) / 10);
  const bottom = lerp(pourY, hitY, progress * progress);
  const streamW = 28;
  ctx.save();
  const drawColumn = (scale: number, alpha: number, shade: number) => {
    ctx.beginPath();
    ctx.moveTo(x0 - streamW * 0.42 * scale, pourY);
    for (let j = 1; j <= 18; j++) {
      const u = j / 18;
      const yy = lerp(pourY, bottom, u);
      const wobble = valueNoise(yy / 36 - frame * 0.9, 1, Math.round(scale * 10)) * 12 * u;
      ctx.lineTo(x0 - streamW * (0.42 + 0.45 * u) * scale - wobble, yy);
    }
    for (let j = 18; j >= 0; j--) {
      const u = j / 18;
      const yy = lerp(pourY, bottom, u);
      const wobble = valueNoise(yy / 36 - frame * 0.9, 5, Math.round(scale * 10)) * 12 * u;
      ctx.lineTo(x0 + streamW * (0.42 + 0.45 * u) * scale + wobble, yy);
    }
    ctx.closePath();
    ctx.fillStyle = rgba(palette.stream, alpha, shade);
    ctx.fill();
  };
  drawColumn(1.15, 0.28, 0.85);
  drawColumn(0.75, 0.36, 1.15);
  drawColumn(0.4, 0.32, 1.35);
  ctx.restore();
  if (progress >= 1) {
    for (let k = 0; k < 28; k++) {
      const r1 = hash01(k * 3 + Math.floor(frame * 0.5) * 7, 41);
      const r2 = hash01(k * 5 + Math.floor(frame * 0.5) * 3, 43);
      const fx = x0 + (r1 - 0.5) * streamW * 4;
      drawFoamPuff(ctx, fx, surfaceY(fx) + 4 - r2 * 22, 4 + 16 * r2 * r2, 0.45);
    }
  }
}

export function drawWater(
  ctx: CanvasRenderingContext2D,
  water: WaterSimulation,
  frame: number,
  options: WaterDrawOptions = {},
): void {
  const state = water.at(frame);
  const { width, floor } = water;
  const palette =
    typeof options.palette === 'object'
      ? options.palette
      : (PALETTES[options.palette ?? 'water'] ?? PALETTES.water);
  const surfaceY = (x: number) => sampleSurface(state.surface, width, x);
  const traceSurface = (dy: number, step = 10) => {
    for (let x = 0; x <= width; x += step) ctx.lineTo(x, surfaceY(x) + dy);
    ctx.lineTo(width, surfaceY(width) + dy);
  };

  let highest = floor;
  for (let i = 0; i < state.surface.length; i++) {
    if (state.surface[i] < highest) highest = state.surface[i];
  }

  // 1. Back perspective surface ribbon.
  for (let x = 0; x < width; x += 6) {
    const yy = surfaceY(x);
    const slope = (surfaceY(Math.min(width, x + 12)) - surfaceY(Math.max(0, x - 12))) / 24;
    const backY = yy - PERSPECTIVE_DEPTH - slope * 8;
    ctx.fillStyle = rgba(palette.sheen, clamp(0.22 - slope * 0.85, 0.06, 0.58));
    ctx.fillRect(x, backY, 6.4, PERSPECTIVE_DEPTH + 2 + slope * 8);
  }
  ctx.strokeStyle = rgba(palette.sheen, 0.52);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let x = 0; x <= width; x += 10) {
    const slope = (surfaceY(Math.min(width, x + 12)) - surfaceY(Math.max(0, x - 12))) / 24;
    const by = surfaceY(x) - PERSPECTIVE_DEPTH - slope * 8;
    if (x === 0) ctx.moveTo(x, by);
    else ctx.lineTo(x, by);
  }
  ctx.stroke();

  // 2. Floating and sinking bodies behind the translucent front liquid plane.
  if (options.drawFloats !== false) {
    for (const body of state.floats) drawFloatBody(ctx, body);
  }

  // 3. Front water body fill.
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, floor);
  traceSurface(0);
  ctx.lineTo(width, floor);
  ctx.closePath();
  const bodyGrad = ctx.createLinearGradient(0, highest, 0, floor);
  bodyGrad.addColorStop(0, palette.surface);
  bodyGrad.addColorStop(1, palette.deep);
  ctx.globalAlpha = 0.78;
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // 4. Clipped underwater caustics and subsurface meniscus band.
  ctx.clip();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 1;
  for (let k = 0; k < 8; k++) {
    const yBase = highest + 32 + k * k * 5.2;
    if (yBase > floor) break;
    ctx.strokeStyle = rgba(palette.sheen, 0.1 * (1 - k / 9));
    ctx.lineWidth = 6 + k * 2.2;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 24) {
      const [s] = sincos(x / (46 + k * 9) + frame / (13 + k) + k * 2);
      const yy = yBase + s * (8 + k * 1.3) + valueNoise(x / 130, k + frame / 46, 3) * 20;
      if (x === 0) ctx.moveTo(x, yy);
      else ctx.lineTo(x, yy);
    }
    ctx.stroke();
  }
  ctx.lineWidth = 18;
  ctx.strokeStyle = rgba(palette.sheen, 0.14);
  ctx.beginPath();
  ctx.moveTo(0, surfaceY(0) + 10);
  traceSurface(10);
  ctx.stroke();
  ctx.restore();

  // 5. Crisp meniscus highlight and steep-crest foam.
  for (let x = 0; x < width; x += 8) {
    const y0 = surfaceY(x);
    const x1 = Math.min(width, x + 8.5);
    const y1 = surfaceY(x1);
    const slope = (y1 - y0) / 8.5;
    const [glint] = sincos(x / 37 + frame / 9);
    const alpha = clamp(0.28 + Math.min(0.35, Math.abs(slope) * 1.3) + 0.22 * glint, 0.08, 0.72);
    ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
    ctx.lineWidth = 1.5 + alpha * 1.8;
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    if (Math.abs(slope) > 0.28) {
      drawFoamPuff(
        ctx,
        x,
        y0 + 2,
        6 + Math.min(18, Math.abs(slope) * 22),
        clamp(Math.abs(slope) * 0.55, 0, 0.5),
      );
    }
  }

  // 6. Pour stream and impact splashes.
  if (water.pourAt >= 0 && frame >= water.pourAt && frame < water.pourEnd) {
    drawPourStream(ctx, water, frame, options.pourY ?? 0, palette, surfaceY);
  }
  for (const s of water.splashes) {
    const age = frame - s.frame;
    if (age < 0 || age > 48) continue;
    const intensity = clamp(s.speed / 32, 0.3, 1.2);
    drawSplashArcs(
      ctx,
      {
        x: s.x,
        y: Math.min(s.y, surfaceY(s.x)),
        count: Math.round(48 * intensity),
        speed: 14 + 14 * intensity,
        angleDeg: -90,
        spreadDeg: 76,
        width: s.width,
        seed: Math.round(s.x) + 31,
        foam: Math.round(14 * intensity),
      },
      age,
      surfaceY,
    );
  }
}
