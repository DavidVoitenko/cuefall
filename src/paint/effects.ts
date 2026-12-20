import { TAU, clamp, lerp, seededRandom, sincos } from '../core/math';
import type { Simulation, Vec2 } from '../core/types';
import type { Rgb } from '../light/types';
import type {
  DebrisConfig,
  HitCsvOptions,
  PaintContext2D,
  ShakeConfig,
  ShakeOffset,
} from './types';

type Hit = Simulation['hits'][number];

export type DebrisColorResolver = (
  hit: Hit,
) => { readonly dust: Rgb; readonly crumb: Rgb } | undefined;

const DEFAULT_SHAKE: Required<ShakeConfig> = {
  enabled: true,
  threshold: 12,
  maxOffset: 16,
  maxAngle: 0.012,
  decay: 7,
  pivot: [960, 540],
};

const DEFAULT_DEBRIS: Required<DebrisConfig> = {
  enabled: true,
  threshold: 10,
  floorTolerance: 95,
  dustColor: [186, 174, 154],
  crumbColor: [118, 108, 94],
};

const FLOOR_NAME_PATTERN = /floor|ground/i;
const STONE_NAME_PATTERN = /stone|slab|brick|rock|concrete|marble|block|shard/i;
const DUST_LIFE = 48;
const CRUMB_LIFE = 40;
const CRUMB_GRAVITY = 1.55;

export function resolveShakeConfig(shake?: boolean | ShakeConfig): Required<ShakeConfig> {
  if (shake === false) {
    return { ...DEFAULT_SHAKE, enabled: false };
  }
  if (shake === true || shake === undefined) {
    return DEFAULT_SHAKE;
  }
  return {
    enabled: shake.enabled ?? DEFAULT_SHAKE.enabled,
    threshold: shake.threshold ?? DEFAULT_SHAKE.threshold,
    maxOffset: shake.maxOffset ?? DEFAULT_SHAKE.maxOffset,
    maxAngle: shake.maxAngle ?? DEFAULT_SHAKE.maxAngle,
    decay: Math.max(0.5, shake.decay ?? DEFAULT_SHAKE.decay),
    pivot: shake.pivot ?? DEFAULT_SHAKE.pivot,
  };
}

export function resolveDebrisConfig(debris?: boolean | DebrisConfig): Required<DebrisConfig> {
  if (debris === false) {
    return { ...DEFAULT_DEBRIS, enabled: false };
  }
  if (debris === true || debris === undefined) {
    return DEFAULT_DEBRIS;
  }
  return {
    enabled: debris.enabled ?? DEFAULT_DEBRIS.enabled,
    threshold: debris.threshold ?? DEFAULT_DEBRIS.threshold,
    floorTolerance: debris.floorTolerance ?? DEFAULT_DEBRIS.floorTolerance,
    dustColor: debris.dustColor ?? DEFAULT_DEBRIS.dustColor,
    crumbColor: debris.crumbColor ?? DEFAULT_DEBRIS.crumbColor,
  };
}

/** Deterministic damped camera shake derived purely from simulation contacts. */
export function cameraShake(
  hits: Simulation['hits'],
  frame: number,
  config?: boolean | ShakeConfig,
): ShakeOffset {
  const cfg = resolveShakeConfig(config);
  if (!cfg.enabled || hits.length === 0) {
    return { x: 0, y: 0, angle: 0 };
  }

  let ox = 0;
  let oy = 0;
  let oa = 0;
  const maxAge = cfg.decay * 6;

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    if (hit.impulse < cfg.threshold) continue;
    const dt = frame - hit.frame;
    if (dt < 0 || dt > maxAge) continue;

    const excess = hit.impulse - cfg.threshold;
    const strength = excess / (excess + 45);
    // Rational decay stays bit-identical across JS engines without libm exp drift.
    const q = 1 + (dt / cfg.decay) * 0.55;
    const env = 1 / (q * q * q * q);
    const amp = strength * env;

    const seed = Math.round(hit.frame * 100) + Math.round(hit.x) * 3 + Math.round(hit.impulse * 10);
    const dirX = seededRandom(1, seed) < 0.5 ? -1 : 1;
    const freqX = 1.9 + seededRandom(2, seed) * 0.8;
    const freqY = 2.4 + seededRandom(3, seed) * 0.9;
    const phaseX = seededRandom(4, seed) * TAU;
    const phaseY = seededRandom(5, seed) * TAU;

    const [sx, cx] = sincos(dt * freqX + phaseX);
    const [sy] = sincos(dt * freqY + phaseY);
    const [, kickY] = sincos(dt * freqY);

    ox += dirX * (0.45 * cx + 0.55 * sx) * cfg.maxOffset * amp;
    oy += (0.65 * kickY + 0.35 * sy) * cfg.maxOffset * amp;
    oa += dirX * sx * cfg.maxAngle * amp;
  }

  return {
    x: clamp(ox, -cfg.maxOffset, cfg.maxOffset),
    y: clamp(oy, -cfg.maxOffset, cfg.maxOffset),
    angle: clamp(oa, -cfg.maxAngle, cfg.maxAngle),
  };
}

function isDustImpact(hit: Hit, floor: number, tolerance: number): boolean {
  if (STONE_NAME_PATTERN.test(hit.a) || STONE_NAME_PATTERN.test(hit.b)) return true;
  if (Math.abs(hit.y - floor) <= tolerance) return true;
  if (FLOOR_NAME_PATTERN.test(hit.a) || FLOOR_NAME_PATTERN.test(hit.b)) {
    return hit.y >= floor - tolerance * 1.6;
  }
  return false;
}

function clusterImpacts(
  hits: Simulation['hits'],
  floor: number,
  frame: number,
  cfg: Required<DebrisConfig>,
): Hit[] {
  const active: Hit[] = [];
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    if (hit.impulse < cfg.threshold) continue;
    const age = frame - hit.frame;
    if (age < 0 || age > DUST_LIFE) continue;
    if (!isDustImpact(hit, floor, cfg.floorTolerance)) continue;

    // Merge simultaneous manifold contacts at the same landing spot.
    let merged = false;
    for (let j = 0; j < active.length; j++) {
      const prev = active[j];
      if (Math.abs(prev.frame - hit.frame) <= 1.5 && Math.abs(prev.x - hit.x) <= 48) {
        if (hit.impulse > prev.impulse) active[j] = hit;
        merged = true;
        break;
      }
    }
    if (!merged) active.push(hit);
  }
  return active;
}

function drawDustCloud(
  ctx: PaintContext2D,
  x: number,
  y: number,
  floor: number,
  strength: number,
  age: number,
  seed: number,
  color: Rgb,
): void {
  const progress = clamp(age / DUST_LIFE, 0, 1);
  const fade = clamp(age / 2.0 + 0.4, 0, 1) * (1 - progress) * (1 - progress * 0.85);
  if (fade <= 0.01) return;

  const count = Math.round(lerp(20, 30, strength));
  const [baseR, baseG, baseB] = color;

  ctx.save();
  for (let i = 0; i < count; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const spread = 0.14 + seededRandom(i * 4 + 1, seed) * 1.05;
    const lift = 0.22 + seededRandom(i * 4 + 2, seed) * 0.88;
    const weight = seededRandom(i * 4 + 3, seed);
    const tone = 0.88 + seededRandom(i * 4 + 4, seed) * 0.2;
    const drag = 1 - 1 / (1 + age * 0.34);

    const radius = lerp(16 + 12 * strength, 42 + 26 * strength, progress) * (0.68 + 0.52 * lift);
    const px = x + side * spread * lerp(48, 165, strength) * drag;
    const rise = lift * lerp(36, 92, strength) * drag;
    // Particles billow upward on impact, then gradually settle back down toward the floor.
    const settle = 0.068 * age * age * (0.45 + 0.55 * weight);
    const py = Math.min(floor - radius * 0.14, y - 8 - rise + settle);

    const r = Math.round(clamp(baseR * tone, 0, 255));
    const g = Math.round(clamp(baseG * tone, 0, 255));
    const b = Math.round(clamp(baseB * tone, 0, 255));
    const alpha = fade * (0.22 + 0.24 * strength) * (0.65 + 0.35 * (1 - weight * 0.4));

    const grad = ctx.createRadialGradient(px, py, 0, px, py, radius);
    grad.addColorStop(0, `rgba(${r},${g},${b},${alpha.toFixed(3)})`);
    grad.addColorStop(0.42, `rgba(${r},${g},${b},${(alpha * 0.66).toFixed(3)})`);
    grad.addColorStop(0.75, `rgba(${r},${g},${b},${(alpha * 0.22).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawStoneCrumbs(
  ctx: PaintContext2D,
  x: number,
  y: number,
  floor: number,
  strength: number,
  age: number,
  seed: number,
  color: Rgb,
): void {
  if (age > CRUMB_LIFE) return;
  const fade = clamp((CRUMB_LIFE - age) / 9, 0, 1);
  if (fade <= 0.01) return;

  const count = Math.round(lerp(18, 30, strength));
  const [r, g, b] = color;

  ctx.save();
  for (let i = 0; i < count; i++) {
    const u = seededRandom(i * 5 + 1, seed + 17);
    const v = seededRandom(i * 5 + 2, seed + 17);
    const w = seededRandom(i * 5 + 3, seed + 17);
    const dir = (u - 0.5) * 2;
    const speed = lerp(7.5, 22, strength) * (0.4 + 0.78 * v);
    const vx = dir * speed * 0.9;
    const vy = -(0.5 + 0.68 * w) * speed;
    const size = lerp(1.8, 6.4, w * w) * (0.75 + 0.45 * strength);

    // Closed-form ballistic flight with one damped floor bounce and settling roll.
    const disc = Math.max(0, vy * vy - 2 * CRUMB_GRAVITY * (y - floor));
    const tHit = (-vy + Math.sqrt(disc)) / CRUMB_GRAVITY;
    let px: number;
    let py: number;
    let spin: number;

    if (age <= tHit) {
      px = x + vx * age;
      py = y + vy * age + 0.5 * CRUMB_GRAVITY * age * age;
      spin = (u - 0.5) * 0.85 * age + v * TAU;
    } else {
      const x1 = x + vx * tHit;
      const vx1 = vx * 0.52;
      const vy1 = -Math.abs(vy + CRUMB_GRAVITY * tHit) * 0.3;
      const tBounce = (-2 * vy1) / CRUMB_GRAVITY;
      const dt = age - tHit;
      if (dt <= tBounce) {
        px = x1 + vx1 * dt;
        py = floor + vy1 * dt + 0.5 * CRUMB_GRAVITY * dt * dt;
        spin = (u - 0.5) * 0.55 * age + v * TAU;
      } else {
        const restDt = Math.min(dt - tBounce, 6);
        px = x1 + vx1 * tBounce + vx1 * 0.14 * restDt;
        py = floor - size * 0.35;
        spin = (u - 0.5) * 0.55 * (tHit + tBounce) + v * TAU;
      }
    }

    const shade = 0.76 + 0.34 * v;
    const cr = Math.round(clamp(r * shade, 0, 255));
    const cg = Math.round(clamp(g * shade, 0, 255));
    const cb = Math.round(clamp(b * shade, 0, 255));

    ctx.save();
    ctx.globalAlpha *= fade * 0.94;
    ctx.translate(px, py);
    ctx.rotate(spin);
    ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
    ctx.beginPath();
    ctx.moveTo(-size, -size * 0.45);
    ctx.lineTo(size * 0.85, -size * 0.72);
    ctx.lineTo(size, size * 0.55);
    ctx.lineTo(-size * 0.55, size * 0.78);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

/** Draws deterministic settling stone dust plumes and falling crumbs at heavy impacts. */
export function drawImpactDebris(
  ctx: PaintContext2D,
  hits: Simulation['hits'],
  floor: number,
  frame: number,
  cfg: Required<DebrisConfig>,
  colorResolver?: DebrisColorResolver,
): void {
  if (!cfg.enabled || hits.length === 0) return;
  const impacts = clusterImpacts(hits, floor, frame, cfg);

  for (let i = 0; i < impacts.length; i++) {
    const hit = impacts[i];
    const age = frame - hit.frame;
    const excess = hit.impulse - cfg.threshold;
    const strength = clamp(excess / (excess + 35), 0.18, 1);
    const impactY = Math.min(hit.y, floor);
    const seed = Math.round(hit.frame * 64) + Math.round(hit.x) * 7 + i * 19;
    const resolved = colorResolver?.(hit);
    const dustColor = resolved?.dust ?? cfg.dustColor;
    const crumbColor = resolved?.crumb ?? cfg.crumbColor;

    drawDustCloud(ctx, hit.x, impactY, floor, strength, age, seed, dustColor);
    drawStoneCrumbs(ctx, hit.x, impactY, floor, strength, age, seed, crumbColor);
  }
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatTimecode(frame: number, fps: number): string {
  const rate = Math.max(1, Math.round(fps));
  const totalFrames = Math.max(0, Math.round(frame));
  const ff = totalFrames % rate;
  const totalSeconds = Math.floor(totalFrames / rate);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

/**
 * Exports simulation contact events as a chronological CSV for sound designers,
 * including exact frame, seconds, SMPTE timecode, coordinates, impulse, and speed.
 */
export function hitsToCsv(simulation: Simulation, fps: number, options?: HitCsvOptions): string {
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`fps must be a positive finite number, got ${fps}`);
  }
  const minImpulse = options?.minImpulse ?? 0;
  const rows = simulation.hits
    .filter((hit) => hit.impulse >= minImpulse)
    .slice()
    .sort((a, b) => a.frame - b.frame || b.impulse - a.impulse);

  const lines = ['frame,time_sec,timecode,a,b,x,y,impulse,speed'];
  for (const hit of rows) {
    const frameStr = Number.isInteger(hit.frame) ? String(hit.frame) : hit.frame.toFixed(2);
    const secStr = (hit.frame / fps).toFixed(4);
    const tc = formatTimecode(hit.frame, fps);
    const speedStr = (hit.speed ?? 0).toFixed(2);
    lines.push(
      [
        frameStr,
        secStr,
        tc,
        csvCell(hit.a),
        csvCell(hit.b),
        hit.x.toFixed(1),
        hit.y.toFixed(1),
        hit.impulse.toFixed(2),
        speedStr,
      ].join(','),
    );
  }
  return lines.join('\n');
}

export type { Vec2 };
