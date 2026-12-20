export type Rgb = readonly [number, number, number];

export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export type LightMaterialName =
  'metal' | 'gold' | 'plastic' | 'glass' | 'stone' | 'wood' | 'paper' | 'leather' | 'fabric';

export interface SurfaceProfile {
  /** Maximum darkening on the side turned away from lights (0..1). */
  shadowDepth: number;
  /** Specular highlight strength multiplier. */
  specular: number;
  /** Conductor tint factor: 0 = white dielectric highlight, 1 = surface-colored highlight. */
  metallic: number;
  /** Grazing-angle rim light strength. */
  rim: number;
  /** How much rim light inherits surface color instead of light color (0..1). */
  rimTint: number;
  /** Minimum gloss response during a softbox sheen sweep. */
  sheen: number;
  /** How strongly colored lights dye the lit side (0..1). */
  colorTint: number;
  /** Specular sharpness exponent factor (higher = tighter highlight). */
  shininess: number;
  /** Conductor Fresnel tint multiplier per channel (0..1). */
  specTint: Rgb;
}

export type FlickerMode = 'fire' | 'lamp';

export interface Light {
  /** Light X coordinate in frame space (pixels). */
  x: number;
  /** Light Y coordinate in frame space (pixels, y down). */
  y: number;
  /** Distance in front of the image plane (pixels, positive toward viewer). */
  height: number;
  /** Light color in 0..255 sRGB channels. */
  color: Rgb;
  /** Intensity multiplier; 0 disables the light. */
  power: number;
  /** Half-falloff radius in frame pixels. */
  radius: number;
  /** Optional specular sharpness override. */
  sharpness?: number;
  /** Optional surface tint override (0..1). */
  tint?: number;
  /** Optional deterministic flicker mode. */
  flicker?: FlickerMode;
  /** Optional seed for flicker phase so moving lights do not jump. */
  phase?: number;
  /** Shadow casting weight (0 disables shadows from this light; default 1). */
  shadow?: number;
  /** Cast shadow depth ratio along the floor (default 0.22). */
  shadowStretch?: number;
}

export interface Pose {
  /** Frame X coordinate of the sprite pivot. */
  x: number;
  /** Frame Y coordinate of the sprite pivot. */
  y: number;
  /** Clockwise rotation in radians (y down). */
  angle: number;
  /** Uniform scale multiplier (default 1). */
  scale: number;
  /** Horizontal pivot fraction in 0..1 (default 0.5). */
  pivotX?: number;
  /** Vertical pivot fraction in 0..1 (default 0.5). */
  pivotY?: number;
  /** Mirror horizontally before rotating. */
  flipX?: boolean;
}

export interface NormalMapOptions {
  /** Silhouette dome curvature strength (0 = flat, 1 = spherical; default 0.75). */
  roundness?: number;
  /** Luminance micro-relief strength (0 = smooth, 1 = strong; default 0.35). */
  detail?: number;
  /** Alpha cutoff below which pixels are treated as transparent (default 8). */
  alphaThreshold?: number;
}

export interface FloorContact {
  /** Darken the bottom edge slightly where the sprite meets the floor. */
  grounding?: boolean;
  /** Subtle upward bounce color reflected from a bright floor (0..255 RGB). */
  bounce?: Rgb;
}

export interface RelightOptions {
  image: PixelBuffer;
  normals?: PixelBuffer;
  material?: LightMaterialName | SurfaceProfile;
  normalOptions?: NormalMapOptions;
}

export interface RenderOptions {
  lights: readonly Light[];
  pose?: Partial<Pose>;
  frame?: number;
  floor?: FloorContact;
  /** Optional ambient color multiplier in 0..255 (default [255, 255, 255]). */
  ambient?: Rgb;
  /** Optional softbox sheen sweep progress in 0..1. */
  sheen?: number;
  /** Sampling stride: 1 = full resolution, 2 or 3 = faster coarse shading. */
  step?: 1 | 2 | 3;
}

export interface Relighter {
  readonly width: number;
  readonly height: number;
  readonly material: SurfaceProfile;
  readonly normals: ImageData;
  render(options: RenderOptions): ImageData;
}

export type FloorSurface = 'marble' | 'lacquer' | 'wood' | 'concrete' | 'carpet' | 'snow' | 'none';

export type ShadowDirection = 'back' | 'forward';

export interface ShadowTilt {
  azimuth: number;
  elevation: number;
}

export interface ShadowContribution {
  light: Light;
  power: number;
  basePower: number;
  weight: number;
}

export type LightPresetName =
  | 'studio'
  | 'sunset'
  | 'morning'
  | 'moonlight'
  | 'campfire'
  | 'candles'
  | 'stage'
  | 'interrogation'
  | 'police'
  | 'beacon'
  | 'tv'
  | 'lightning'
  | 'neon'
  | 'gold';

export interface PresetOptions {
  width?: number;
  height?: number;
  floorY?: number;
  accent?: Rgb;
  secondary?: Rgb;
}

export function clamp(value: number, min = 0, max = 1): number {
  return value < min ? min : value > max ? max : value;
}

/** Creates a browser ImageData when available, or a structurally compatible Node buffer. */
export function makeImageData(
  width: number,
  height: number,
  data?: Uint8ClampedArray<ArrayBuffer>,
): ImageData {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const pixels = data ?? new Uint8ClampedArray(w * h * 4);
  if (typeof ImageData === 'function') {
    return new ImageData(pixels, w, h);
  }
  return { width: w, height: h, data: pixels, colorSpace: 'srgb' };
}
