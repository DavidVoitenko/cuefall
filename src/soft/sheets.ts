import {
  clamp,
  hash01,
  lerp,
  normalize3,
  parseColor,
  PI,
  rgba,
  sincos,
  TAU,
  valueNoise,
  type RGB,
  type Vec2,
  type Vec3,
} from './util';

export type { RGB, Vec2, Vec3 };

export interface SheetsOptions {
  /** Number of paper sheets in the stack. */
  readonly count: number;
  /** Frame when the wind gust hits the stack. */
  readonly gustAt: number;
  /** Wind direction: 1 (left to right) or -1 (right to left). */
  readonly direction: 1 | -1;
  /** Number of output frames to simulate (0 .. duration inclusive). */
  readonly duration: number;
  /** Stack horizontal center in pixels (default 560 for right wind, 1360 for left). */
  readonly x?: number;
  /** Floor y coordinate in pixels (default 940). */
  readonly floor?: number;
  /** Sheet width in pixels (default 220). */
  readonly sheetWidth?: number;
  /** Sheet height in pixels (default 290). */
  readonly sheetHeight?: number;
  /** Number of frames over which sheets peel off the stack (default 46). */
  readonly spread?: number;
  /** Gust wind speed in px / frame (default 34). */
  readonly strength?: number;
  /** Fraction of the stack that remains on the floor (default 0.25). */
  readonly remaining?: number;
  /** Optional stray sheets blown in from offscreen (default 0). */
  readonly strayCount?: number;
  /** Number of visual variants assigned across sheets (default 1). */
  readonly variants?: number;
}

export interface SheetPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly angle: number;
  readonly bend: number;
  readonly curl: number;
  readonly roll: number;
  readonly yaw: number;
  readonly width: number;
  readonly height: number;
}

export interface SheetTrack {
  readonly index: number;
  readonly liftAt: number;
  readonly variant: number;
  readonly data: Float32Array;
}

export interface OrderedSheetPose extends SheetPose {
  readonly index: number;
  readonly liftAt: number;
  readonly variant: number;
}

export interface SheetsSimulation {
  readonly count: number;
  readonly duration: number;
  readonly direction: 1 | -1;
  readonly x: number;
  readonly floor: number;
  readonly sheetWidth: number;
  readonly sheetHeight: number;
  readonly wind: Float32Array;
  readonly sheets: readonly SheetTrack[];
  poseAt(index: number, frame: number): SheetPose;
  at(frame: number): readonly OrderedSheetPose[];
}

export interface SheetDrawOptions {
  readonly light?: Vec3;
  readonly strips?: number;
  readonly image?: CanvasImageSource & { readonly width: number; readonly height: number };
  readonly frontColor?: string | RGB;
  readonly backColor?: string | RGB;
  readonly center?: Vec2;
  readonly floor?: number;
  readonly shadowColor?: string | RGB;
}

export const SHEET_FIELDS = 8;
const STACK_THICKNESS = 3.1;
const CAMERA_DEPTH = 2100;
const CAMERA_TILT = 0.24;

export function simulateSheets(options: SheetsOptions): SheetsSimulation {
  const count = Math.max(1, Math.round(options.count));
  const strayCount = Math.max(0, Math.round(options.strayCount ?? 0));
  const duration = Math.max(1, Math.round(options.duration));
  const dir: 1 | -1 = options.direction < 0 ? -1 : 1;
  const stackX = options.x ?? (dir > 0 ? 560 : 1360);
  const floor = options.floor ?? 940;
  const sheetWidth = options.sheetWidth ?? 220;
  const sheetHeight = options.sheetHeight ?? 290;
  const spread = Math.max(1, options.spread ?? 46);
  const strength = options.strength ?? 34;
  const remaining = clamp(options.remaining ?? 0.25, 0, 1);
  const variants = Math.max(1, Math.round(options.variants ?? 1));
  const gustAt = options.gustAt;

  const wind = new Float32Array(duration + 1);
  for (let t = 0; t <= duration; t++) {
    const u = t - gustAt;
    const gustWave = 1 + 0.28 * valueNoise(t / 11, 0, 3);
    wind[t] =
      u < 0
        ? (3 + 3.5 * clamp((u + 26) / 26)) * gustWave
        : strength * gustWave * (u < 5 ? 0.3 + 0.14 * u : Math.max(0.34, 1 - (u - 5) / 110));
  }

  const kept = Math.round(count * remaining);
  const airborne = Math.max(1, count - kept);
  const sheets: SheetTrack[] = [];

  for (let i = 0; i < count + strayCount; i++) {
    const isStray = i >= count;
    const willFly = i < count - kept;
    const liftAt = isStray
      ? Math.round(gustAt + 8 + ((i - count) / Math.max(1, strayCount)) * 96 + hash01(i, 2) * 5)
      : willFly
        ? Math.round(
            gustAt +
              1 +
              spread * (i / airborne) * (0.55 + (0.45 * i) / airborne) +
              hash01(i, 2) * 2,
          )
        : 1e9;

    let x = stackX + (hash01(i, 3) - 0.5) * 16;
    let y = floor - Math.max(1, count - i) * STACK_THICKNESS;
    let z = (hash01(i, 5) - 0.5) * 12;
    let angle = PI;
    let bend = 0;
    let curl = 0;
    let roll = 0;
    let yaw = -PI * 0.5 + (hash01(i, 4) - 0.5) * 0.12;
    let vx = 0;
    let vy = 0;
    let spin = 0;
    let vz = 0;
    let vRoll = 0;
    let landed = false;

    const vYaw = (hash01(i, 6) - 0.5) * 0.08;
    const zTarget = hash01(i, 7) * hash01(i, 7) * 620 - 190;
    const spinBias = (hash01(i, 8) - 0.5) * 0.02;
    const data = new Float32Array((duration + 1) * SHEET_FIELDS);

    for (let t = 0; t <= duration; t++) {
      const base = t * SHEET_FIELDS;
      data[base] = x;
      data[base + 1] = y;
      data[base + 2] = z;
      data[base + 3] = angle;
      data[base + 4] = bend;
      data[base + 5] = curl;
      data[base + 6] = roll;
      data[base + 7] = yaw;
      if (t === duration) break;

      const wSpeed = wind[t];
      if (t < liftAt) {
        if (isStray) {
          x = dir > 0 ? -380 : 2300;
          y = 40 + 720 * hash01(i, 14);
          z = zTarget * 0.6;
          angle = TAU * hash01(i, 15);
          roll = (hash01(i, 16) - 0.5) * 1.4;
          yaw = -PI * 0.5 + (hash01(i, 17) - 0.5) * 1.8;
          continue;
        }
        const nearTop = clamp(1 - i / 7) * clamp((wSpeed - 2) / 9);
        const targetCurl =
          nearTop * (0.55 + 0.45 * valueNoise(t / 3.2, i * 0.7, 5)) * (t > liftAt - 9 ? 1.5 : 1);
        curl += (targetCurl - curl) * 0.4;
        continue;
      }

      if (t === liftAt) {
        vx = dir * (isStray ? 24 : 6 + 12 * hash01(i, 18));
        vy = isStray ? (hash01(i, 9) - 0.5) * 10 : -9 - 6 * hash01(i, 9);
        spin = -(0.1 + 0.16 * hash01(i, 10)) * (hash01(i, 11) < 0.7 ? 1 : -1);
        vz = 2 + 5 * hash01(i, 12);
        vRoll = (hash01(i, 13) - 0.5) * 0.1;
      }

      for (let s = 0; s < 4; s++) {
        const dt = 0.25;
        const tt = t + s * dt;
        const ramp = clamp((tt - liftAt) / 10);
        const wx = dir * wSpeed * (1 + 0.55 * valueNoise(x / 420 - tt * 0.05, y / 360, 21));
        const wy =
          wSpeed *
          (0.62 * valueNoise(x / 380 - tt * 0.06, y / 340 + 7, 33) -
            (0.3 + 0.75 * hash01(i, 19)) * clamp(1 - (tt - liftAt) / 46) -
            (y > floor - 260 ? 0.12 : 0));
        const [sa, ca] = sincos(angle);
        const ux = vx - wx;
        const uy = vy - wy;
        const vt = ux * ca + uy * sa;
        const vn = -ux * sa + uy * ca;
        const kn = 0.0105 * Math.abs(vn) * dt;
        const dn = (-vn * kn) / (1 + kn);
        const dk = -vt * 0.012 * dt;
        vx += dk * ca - dn * sa;
        vy += dk * sa + dn * ca + 0.82 * dt;

        spin +=
          (clamp(-vt * vn * 0.00016, -0.06, 0.06) +
            0.012 * valueNoise(tt / 9, i * 1.3, 41) +
            spinBias * 0.2) *
          dt;
        spin /= 1 + (0.05 + 0.5 * Math.abs(spin)) * dt;
        vz += ((zTarget - z) * 0.004 + 1.2 * valueNoise(tt / 14, i * 2.1, 55)) * dt;
        vz /= 1 + 0.06 * dt;

        x += vx * dt;
        y += vy * dt;
        z += vz * dt;
        angle += spin * dt * 2.1;
        yaw += vYaw * ramp * dt * 2;
        roll += vRoll * ramp * dt;
        bend += (clamp(vn * 0.075, -1.5, 1.5) - bend) * 0.3 * dt;
        curl *= 1 - 0.22 * dt;

        const floorLimit = floor - 6;
        const touchesFloor = y > floorLimit;
        if (touchesFloor) y = floorLimit;
        if (touchesFloor && vy > 0) {
          landed = true;
          vy = -vy * 0.12;
          vx *= 0.86;
          const flatAngle = Math.round(angle / PI) * PI;
          angle += (flatAngle - angle) * 0.34;
          spin *= 0.5;
          bend *= 0.7;
          yaw += roll * 0.3;
          roll *= 0.7;
        } else if (landed && y > floorLimit - 3) {
          vx *= 0.97;
        }
      }
    }

    sheets.push({ index: i, liftAt, variant: Math.floor(hash01(i, 1) * variants), data });
  }

  const poseAt = (index: number, frame: number): SheetPose => {
    const track = sheets[clamp(index, 0, sheets.length - 1)];
    const u = clamp(frame, 0, duration);
    const a = Math.min(Math.floor(u), duration - 1);
    const frac = u - a;
    const read = (k: number) =>
      lerp(track.data[a * SHEET_FIELDS + k], track.data[(a + 1) * SHEET_FIELDS + k], frac);
    return {
      x: read(0),
      y: read(1),
      z: read(2),
      angle: read(3),
      bend: read(4),
      curl: read(5),
      roll: read(6),
      yaw: read(7),
      width: sheetWidth,
      height: sheetHeight,
    };
  };

  return {
    count,
    duration,
    direction: dir,
    x: stackX,
    floor,
    sheetWidth,
    sheetHeight,
    wind,
    sheets,
    poseAt,
    at(frame: number): readonly OrderedSheetPose[] {
      const resting: OrderedSheetPose[] = [];
      const flying: OrderedSheetPose[] = [];
      for (const track of sheets) {
        const pose: OrderedSheetPose = {
          ...poseAt(track.index, frame),
          index: track.index,
          liftAt: track.liftAt,
          variant: track.variant,
        };
        if (frame < track.liftAt) resting.push(pose);
        else flying.push(pose);
      }
      resting.reverse();
      flying.sort((a, b) => a.z - b.z);
      return [...resting, ...flying];
    },
  };
}

function projectPoint(x: number, y: number, z: number, center: Vec2): Vec2 {
  const k = 1 / (1 - Math.min(z, CAMERA_DEPTH * 0.7) / CAMERA_DEPTH);
  return [center[0] + (x - center[0]) * k, center[1] + (y - center[1]) * k + z * CAMERA_TILT * k];
}

export function drawSheet(
  ctx: CanvasRenderingContext2D,
  pose: SheetPose,
  options: SheetDrawOptions = {},
): void {
  const center: Vec2 = options.center ?? [960, 500];
  const light = normalize3(options.light ?? [-0.38, -0.72, 0.58]);
  const strips = Math.max(
    2,
    Math.round(options.strips ?? (Math.abs(pose.bend) + Math.abs(pose.curl) > 0.02 ? 9 : 3)),
  );
  const frontRgb = parseColor(options.frontColor ?? '#f4efe4');
  const backRgb = parseColor(options.backColor ?? '#e3dacb');
  const shadowRgb = parseColor(options.shadowColor ?? [28, 22, 18]);

  if (options.floor !== undefined) {
    const heightAbove = options.floor - pose.y;
    if (heightAbove >= 0 && heightAbove < 420) {
      const [sx, sy] = projectPoint(pose.x + 14, options.floor, pose.z, center);
      const alpha = 0.28 * (1 - heightAbove / 420);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      grad.addColorStop(0, rgba(shadowRgb, alpha));
      grad.addColorStop(1, rgba(shadowRgb, 0));
      ctx.save();
      ctx.translate(sx, sy);
      ctx.scale(pose.width * (0.58 + heightAbove / 900), 18 + heightAbove * 0.05);
      ctx.fillStyle = grad;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
  }

  const [sp, cp] = sincos(pose.yaw);
  const [sk, ck] = sincos(pose.roll);
  const uAxis: Vec3 = [-sp, 0, cp];
  const angles: number[] = [];
  const spine: Vec2[] = [[0, 0]];
  const segLen = pose.height / strips;
  for (let i = 0; i < strips; i++) {
    const s = (i + 0.5) / strips;
    const a = pose.angle + pose.bend * (s - 0.5) + pose.curl * 1.9 * s * s * s;
    angles.push(a);
    const [sa, ca] = sincos(a);
    const prev = spine[spine.length - 1];
    spine.push([prev[0] + ca * segLen, prev[1] + sa * segLen]);
  }

  const mid = spine[strips >> 1];
  const [cx, cy] = projectPoint(pose.x, pose.y, pose.z, center);
  const corner = (i: number, side: number): Vec2 => {
    const along = spine[i][0] - mid[0];
    const down = spine[i][1] - mid[1];
    const [px, py] = projectPoint(
      pose.x + along * cp + uAxis[0] * side * pose.width * 0.5,
      pose.y + down,
      pose.z + along * sp + uAxis[2] * side * pose.width * 0.5,
      center,
    );
    return [cx + (px - cx) * ck - (py - cy) * sk, cy + (px - cx) * sk + (py - cy) * ck];
  };

  for (let i = 0; i < strips; i++) {
    const a0 = corner(i, -1);
    const c0 = corner(i, 1);
    const d0 = corner(i + 1, -1);
    const e0 = corner(i + 1, 1);
    const vx = (c0[0] - a0[0] + e0[0] - d0[0]) * 0.5;
    const vy = (c0[1] - a0[1] + e0[1] - d0[1]) * 0.5;
    const wx = (d0[0] - a0[0] + e0[0] - c0[0]) * 0.5;
    const wy = (d0[1] - a0[1] + e0[1] - c0[1]) * 0.5;
    const frontFacing = vx * wy - vy * wx > 0;

    const [su, cu] = sincos(angles[i]);
    const dirVec: Vec3 = [cu * cp, su, cu * sp];
    const normal: Vec3 = [
      uAxis[1] * dirVec[2] - uAxis[2] * dirVec[1],
      uAxis[2] * dirVec[0] - uAxis[0] * dirVec[2],
      uAxis[0] * dirVec[1] - uAxis[1] * dirVec[0],
    ];
    const sign = frontFacing ? 1 : -1;
    const nl = (normal[0] * light[0] + normal[1] * light[1] + normal[2] * light[2]) * sign;
    const brightness = 0.73 + 0.37 * Math.max(0, nl) + 0.16 * Math.max(0, -nl);

    if (options.image) {
      const img = options.image;
      const stripH = img.height / strips;
      const stripLen = Math.sqrt(wx * wx + wy * wy);
      const pad = stripLen > 0.5 ? Math.min(stripH * 0.6, (stripH / stripLen) * 2.2) : 0;
      const drawH = Math.min(stripH + pad, img.height - i * stripH);
      const ox = (a0[0] + c0[0] - vx) * 0.5;
      const oy = (a0[1] + c0[1] - vy) * 0.5;
      ctx.save();
      ctx.transform(vx / img.width, vy / img.width, wx / stripH, wy / stripH, ox, oy);
      if (!frontFacing) {
        ctx.translate(img.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(img, 0, i * stripH, img.width, drawH, 0, 0, img.width, drawH);
      if (!frontFacing) {
        ctx.fillStyle = rgba(backRgb, 0.78);
        ctx.fillRect(0, 0, img.width, drawH);
      }
      ctx.fillStyle =
        brightness < 1
          ? `rgba(34,24,18,${clamp((1 - brightness) * 0.75)})`
          : `rgba(255,252,240,${clamp((brightness - 1) * 1.1)})`;
      ctx.fillRect(0, 0, img.width, drawH);
      ctx.restore();
    } else {
      const baseRgb = frontFacing ? frontRgb : backRgb;
      ctx.beginPath();
      ctx.moveTo(a0[0], a0[1]);
      ctx.lineTo(c0[0], c0[1]);
      ctx.lineTo(e0[0], e0[1]);
      ctx.lineTo(d0[0], d0[1]);
      ctx.closePath();
      ctx.fillStyle = rgba(baseRgb, 1, brightness);
      ctx.fill();
      ctx.strokeStyle = rgba(baseRgb, 0.35, brightness * 0.72);
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
  }
}

export function drawSheets(
  ctx: CanvasRenderingContext2D,
  sim: SheetsSimulation,
  frame: number,
  options: SheetDrawOptions = {},
): void {
  const ordered = sim.at(frame);
  const shadowRgb = parseColor(options.shadowColor ?? [28, 22, 18]);
  if (ordered.some((s) => frame < s.liftAt)) {
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, rgba(shadowRgb, 0.5));
    grad.addColorStop(1, rgba(shadowRgb, 0));
    ctx.save();
    ctx.translate(sim.x, sim.floor + 8);
    ctx.scale(sim.sheetWidth * 0.74, sim.sheetHeight * 0.24);
    ctx.fillStyle = grad;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  for (const pose of ordered) {
    drawSheet(ctx, pose, {
      ...options,
      floor: frame >= pose.liftAt ? sim.floor : undefined,
      strips: options.strips ?? (frame < pose.liftAt && pose.curl <= 0.02 ? 3 : 9),
    });
  }
}
