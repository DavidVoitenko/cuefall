import { dominantLights, shadowTilt } from './lights';
import { clamp, type FloorSurface, type Light, type Rgb, type ShadowDirection } from './types';

export interface FloorProfile {
  shadow: number;
  reflection: number;
  bounce?: Rgb;
}

/** Maximum combined opacity of floor shadows on the stage. */
export const SHADOW_MAX_OPACITY = 0.45;

export const FLOOR_SURFACES: Record<FloorSurface, FloorProfile> = {
  marble: { shadow: 0.5, reflection: 0.36 },
  lacquer: { shadow: 0.62, reflection: 0.24, bounce: [150, 110, 70] },
  wood: { shadow: 0.78, reflection: 0.13, bounce: [130, 90, 54] },
  concrete: { shadow: 0.82, reflection: 0.04, bounce: [110, 108, 104] },
  carpet: { shadow: 0.8, reflection: 0 },
  snow: { shadow: 0.6, reflection: 0, bounce: [214, 226, 255] },
  none: { shadow: 0, reflection: 0 },
};

export interface ShadowCanvasContext {
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  fill(): void;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradient;
  fillStyle: string | CanvasGradient | CanvasPattern;
  globalAlpha: number;
  globalCompositeOperation?: GlobalCompositeOperation;
}

export interface ShadowOptions {
  /** Center X of the object's footprint on the floor (frame pixels). */
  x: number;
  /** Y coordinate of the floor contact line (frame pixels). */
  floorY: number;
  /** Object width before scaling (frame pixels). */
  width: number;
  /** Object height before scaling (frame pixels). */
  height: number;
  /** Height of the object's base above the floor (>= 0, default 0). */
  elevation?: number;
  /** Scene lights casting directional floor shadows. */
  lights: readonly Light[];
  /** Frame number for flickering lights (default 0). */
  frame?: number;
  /** Shadow color in 0..255 RGB (default [24, 18, 10]). */
  color?: Rgb;
  /** Overall shadow opacity multiplier in 0..1 (default 1). */
  opacity?: number;
  /** Floor material preset controlling shadow density (default 'wood'). */
  surface?: FloorSurface;
  /** Cast behind the object along the floor ('back') or toward the viewer ('forward'). */
  direction?: ShadowDirection;
  /** Object rotation in radians; widens footprint as an object tips over. */
  angle?: number;
  /** Uniform scale multiplier (default 1). */
  scale?: number;
}

export interface ShadowEllipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  skewX: number;
  opacity: number;
  color: Rgb;
}

export interface ShadowPlan {
  contact: ShadowEllipse | null;
  casts: ShadowEllipse[];
}

function darkenColor(color: Rgb, factor: number): Rgb {
  return [
    Math.round(color[0] * factor),
    Math.round(color[1] * factor),
    Math.round(color[2] * factor),
  ];
}

/** Pure geometric layout of contact and directional floor shadows for testing or custom renderers. */
export function computeShadows(options: ShadowOptions): ShadowPlan {
  const floor = FLOOR_SURFACES[options.surface ?? 'wood'];
  const opacity = clamp(options.opacity ?? 1, 0, 1);
  if (opacity <= 0 || floor.shadow <= 0) {
    return { contact: null, casts: [] };
  }

  const elevation = Math.max(0, options.elevation ?? 0);
  const scale = Math.max(1e-4, options.scale ?? 1);
  const angle = options.angle ?? 0;
  const color: Rgb = options.color ?? [24, 18, 10];
  const frame = options.frame ?? 0;
  const direction = options.direction ?? 'back';

  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const footW = (options.width * cos + options.height * sin) * scale;
  const projH = options.height * scale;

  const contactDecay = Math.exp(-elevation / 14);
  const contact: ShadowEllipse | null =
    contactDecay > 0.03
      ? {
          cx: options.x,
          cy: options.floorY,
          rx: Math.max(4, footW * 0.52),
          ry: Math.max(3, Math.min(28, footW * 0.09)),
          skewX: 0,
          opacity: clamp(0.85 * contactDecay * opacity, 0, 1),
          color: darkenColor(color, 0.45),
        }
      : null;

  const dom = dominantLights(options.lights, options.x, options.floorY - projH * 0.5, frame);
  if (dom.length === 0) {
    return { contact, casts: [] };
  }

  // Smoothly fade and widen cast shadows with height so ceiling-hung objects cast almost nothing.
  const refHeight = Math.max(360, options.floorY * 0.78);
  const hNorm = clamp(elevation / refHeight, 0, 1);
  const farFade = ((1 - hNorm) * (1 - hNorm)) / (1 + elevation / 240);
  if (farFade < 0.005) {
    return { contact, casts: [] };
  }

  const totalWeight = dom.reduce((acc, item) => acc + item.weight, 0);
  const share = 1 / (1 + 0.515 * (totalWeight - dom[0].weight));
  const soften = 1 + elevation / 220;
  const castColor = darkenColor(color, 0.65);

  const casts: ShadowEllipse[] = [];
  for (let i = 0; i < dom.length; i++) {
    const { light, power, weight } = dom[i];
    const castOpacity = clamp(
      floor.shadow * opacity * farFade * weight * share * clamp(0.45 + power * 0.6, 0, 1),
      0,
      1,
    );
    if (castOpacity < 0.004) continue;

    const tilt = shadowTilt(light, options.x, options.floorY, direction);
    const stretch = Math.abs(tilt.elevation);
    const len = projH * stretch;
    const dirSign = tilt.elevation < 0 ? -1 : 1;

    casts.push({
      cx: options.x + tilt.azimuth * (elevation + projH * 0.35),
      cy: options.floorY + dirSign * (elevation * stretch * 0.4 + len * 0.42),
      rx: Math.max(6, (footW * 0.54 + Math.abs(tilt.azimuth) * projH * 0.22) * soften),
      ry: Math.max(5, (footW * 0.1 + len * 0.46) * soften),
      skewX: clamp(tilt.azimuth * 0.35, -0.6, 0.6),
      opacity: castOpacity,
      color: castColor,
    });
  }

  return { contact, casts };
}

function drawSoftEllipse(ctx: ShadowCanvasContext, ellipse: ShadowEllipse, tight: boolean): void {
  const [r, g, b] = ellipse.color;
  ctx.save();
  ctx.globalAlpha *= ellipse.opacity;
  ctx.translate(ellipse.cx, ellipse.cy);
  if (ellipse.skewX !== 0) {
    ctx.transform(1, 0, ellipse.skewX, 1, 0, 0);
  }
  ctx.scale(ellipse.rx, ellipse.ry);

  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  if (tight) {
    grad.addColorStop(0, `rgba(${r},${g},${b},0.95)`);
    grad.addColorStop(0.55, `rgba(${r},${g},${b},0.48)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  } else {
    grad.addColorStop(0, `rgba(${r},${g},${b},0.85)`);
    grad.addColorStop(0.45, `rgba(${r},${g},${b},0.42)`);
    grad.addColorStop(0.78, `rgba(${r},${g},${b},0.12)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  }

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Draws soft directional cast shadows and a tight contact shadow onto a 2D canvas floor. */
export function castShadow(ctx: ShadowCanvasContext, options: ShadowOptions): ShadowPlan {
  const plan = computeShadows(options);
  for (const cast of plan.casts) {
    drawSoftEllipse(ctx, cast, false);
  }
  if (plan.contact) {
    drawSoftEllipse(ctx, plan.contact, true);
  }
  return plan;
}
