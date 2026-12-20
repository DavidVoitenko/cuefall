import type { ShadowCanvasContext } from '../light/shadow';
import type { BodyState, Simulation, Vec2 } from '../core/types';
import type { FloorSurface, Light, Rgb, ShadowDirection } from '../light/types';

export type SpriteSource = CanvasImageSource & {
  readonly width: number;
  readonly height: number;
};

/** BodyState extended with an optional layer field for painter depth sorting. */
export type LayeredBodyState = BodyState & {
  readonly layer?: number;
};

/**
 * Structural subset of CanvasRenderingContext2D needed by the painter.
 * Compatible with DOM canvases, OffscreenCanvas, and headless test fakes.
 */
export interface PaintContext2D extends ShadowCanvasContext {
  rotate(angle: number): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  clip(): void;
  stroke(): void;
  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(
    image: CanvasImageSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap?: CanvasLineCap;
  lineJoin?: CanvasLineJoin;
  readonly canvas?: { readonly width: number; readonly height: number };
  clearRect?(x: number, y: number, w: number, h: number): void;
  fillRect?(x: number, y: number, w: number, h: number): void;
  createLinearGradient?(x0: number, y0: number, x1: number, y1: number): CanvasGradient;
  getImageData?(sx: number, sy: number, sw: number, sh: number): ImageData;
  putImageData?(imageData: ImageData, dx: number, dy: number): void;
}

export interface ShadowConfig {
  /** Enable or disable floor shadows (default true). */
  enabled?: boolean;
  /** Overall shadow opacity in 0..1 (default 0.85). */
  opacity?: number;
  /** Floor material preset controlling shadow density (default 'concrete'). */
  surface?: FloorSurface;
  /** Shadow color in 0..255 RGB (default [22, 18, 14]). */
  color?: Rgb;
  /** Cast direction along the floor (default 'back'). */
  direction?: ShadowDirection;
}

export interface ShakeConfig {
  /** Enable or disable camera impact shake (default true). */
  enabled?: boolean;
  /** Minimum contact impulse that triggers camera shake (default 12). */
  threshold?: number;
  /** Maximum pixel translation per axis (default 16). */
  maxOffset?: number;
  /** Maximum camera roll in radians (default 0.012). */
  maxAngle?: number;
  /** Decay length in frames (default 7). */
  decay?: number;
  /** Camera roll pivot in canvas coordinates (default [960, 540]). */
  pivot?: Vec2;
}

export interface MotionBlurConfig {
  /** Enable or disable 180-degree shutter motion blur (default true). */
  enabled?: boolean;
  /** Shutter angle in degrees (default 180 = 0.5 frame exposure). */
  shutterAngle?: number;
  /** Minimum body displacement in pixels per frame before blur engages (default 6). */
  minSpeed?: number;
  /** Maximum samples accumulated for fast bodies (default 8). */
  maxSamples?: number;
}

export interface DebrisConfig {
  /** Enable or disable stone-floor dust and crumbs on heavy impacts (default true). */
  enabled?: boolean;
  /** Minimum contact impulse that kicks up dust and crumbs (default 10). */
  threshold?: number;
  /** Vertical band around the floor line counted as a floor impact (default 95). */
  floorTolerance?: number;
  /** Dust puff color in 0..255 RGB (overrides auto-sampled material color). */
  dustColor?: Rgb;
  /** Stone crumb color in 0..255 RGB (overrides auto-sampled material color). */
  crumbColor?: Rgb;
}

export interface CameraState {
  /** Zoom scale factor around (x, y); > 1 zooms in, 1 = neutral. */
  readonly zoom: number;
  /** Focal point X coordinate in stage pixels. */
  readonly x: number;
  /** Focal point Y coordinate in stage pixels. */
  readonly y: number;
}

export type CameraConfig = CameraState | ((frame: number) => CameraState);

export interface PainterOptions {
  sprites: Readonly<Record<string, SpriteSource>>;
  floor: number;
  lights?: readonly Light[];
  shadow?: boolean | ShadowConfig;
  shake?: boolean | ShakeConfig;
  motionBlur?: boolean | MotionBlurConfig;
  debris?: boolean | DebrisConfig;
  /** Optional static or animated zoom camera around a focal point. */
  camera?: CameraConfig;
  /** Optional fallback layer ordering keyed by body name or sprite id. */
  layers?: Readonly<Record<string, number>>;
  /** Highlight color stroked along lit shattered shard bevels. */
  shardEdgeColor?: string;
}

export interface ShakeOffset {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}

export interface Painter {
  draw(ctx: PaintContext2D, simulation: Simulation, frame: number): void;
  shakeAt(simulation: Simulation, frame: number): ShakeOffset;
}

export interface HitCsvOptions {
  /** Minimum contact impulse to include in the exported CSV (default 0). */
  minImpulse?: number;
}
