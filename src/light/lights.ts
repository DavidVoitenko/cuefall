import {
  clamp,
  type Light,
  type LightPresetName,
  type PresetOptions,
  type Rgb,
  type ShadowContribution,
  type ShadowDirection,
  type ShadowTilt,
} from './types';

/** Deterministic hash in [0, 1) using integer mixing — identical across JS engines. */
export function hash01(seed: number): number {
  let n = Math.imul(Math.floor(seed * 997) ^ 0x9e3779b9, 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function beaconPulse(frame: number, period: number, phase = 0): number {
  const v = clamp(Math.cos((frame / period + phase) * Math.PI * 2) * 1.5 - 0.25, 0, 1);
  return Math.pow(v, 0.8);
}

/** Deterministic flicker multiplier for fire or unstable lamps. */
export function lightFlicker(light: Light, frame: number): number {
  if (light.flicker === 'fire') {
    const phase = light.phase ?? light.x;
    return 0.86 + 0.14 * Math.sin(frame * 0.9 + phase) * Math.sin(frame * 0.37 + 1);
  }
  if (light.flicker === 'lamp') {
    const phase = light.phase ?? 0;
    return 0.96 + 0.04 * Math.sin(frame * 2.1 + phase) * Math.sin(frame * 0.53 + phase);
  }
  return 1;
}

/** Instantaneous light power including deterministic flicker. */
export function effectivePower(light: Light, frame = 0): number {
  if (light.power <= 0) {
    return 0;
  }
  return light.power * lightFlicker(light, frame);
}

/** Cast shadow tilt (horizontal azimuth and floor depth ratio) for an object at (x, y). */
export function shadowTilt(
  light: Light,
  x: number,
  y: number,
  direction: ShadowDirection = 'back',
): ShadowTilt {
  const stretch = light.shadowStretch ?? 0.22;
  const h = Math.max(260, y - light.y);

  if (direction === 'forward' || light.y > y - 40) {
    return {
      azimuth: clamp(((x - light.x) / h) * 0.75, -0.95, 0.95),
      elevation: stretch,
    };
  }

  // Distant lights (large radius) cast parallel-feeling shadows across the whole stage.
  const distant = light.radius >= 3500;
  const dx = (distant ? x : x) - light.x;
  const a = dx / h;
  const slant = a * 1.1 + (distant ? 0.3 * Math.tanh(a * 6) : 0);
  return {
    azimuth: clamp(slant, -1.05, 1.05),
    elevation: -0.5 * stretch,
  };
}

function shadowRankings(
  lights: readonly Light[],
  x: number,
  y: number,
  frame: number,
): ShadowContribution[] {
  const list: ShadowContribution[] = [];
  for (const light of lights) {
    const shadowGain = light.shadow ?? 1;
    if (shadowGain <= 0 || light.power <= 0) {
      continue;
    }
    const r = Math.max(1, light.radius);
    const dx = light.x - x;
    const dy = light.y - y + 200;
    const atten = 1 / (1 + (dx * dx + dy * dy) / (r * r));
    const basePower = shadowGain * light.power * atten;
    if (basePower <= 0) {
      continue;
    }
    list.push({
      light,
      basePower,
      power: basePower * lightFlicker(light, frame),
      weight: 1,
    });
  }
  list.sort((a, b) => b.basePower - a.basePower);
  return list;
}

/**
 * Picks up to three strongest shadow-casting lights with smooth entry weights
 * so secondary shadows fade in gradually instead of popping on flicker frames.
 */
export function dominantLights(
  lights: readonly Light[],
  x: number,
  y: number,
  frame = 0,
): ShadowContribution[] {
  const ranked = shadowRankings(lights, x, y, frame).slice(0, 3);
  if (ranked.length === 0) {
    return [];
  }
  const top = ranked[0].basePower;
  const result: ShadowContribution[] = [];
  for (const item of ranked) {
    const weight =
      smoothstep(0.04, 0.15, item.basePower) *
      smoothstep(0.45, 0.65, item.basePower / top) *
      clamp(item.power / Math.max(item.basePower, 1e-4), 0, 1);
    if (weight > 0) {
      result.push({ ...item, weight });
    }
  }
  return result;
}

/** Normalized cubic-weighted light shares summing to 1 for single-direction effects. */
export function lightWeights(
  lights: readonly Light[],
  x: number,
  y: number,
  frame = 0,
): { light: Light; weight: number }[] {
  const ranked = shadowRankings(lights, x, y, frame);
  let sum = 0;
  const powered = ranked.map((item) => {
    const v = item.power * item.power * item.power;
    sum += v;
    return { light: item.light, v };
  });
  if (sum <= 0) {
    return [];
  }
  return powered.map((item) => ({ light: item.light, weight: item.v / sum }));
}

/** Built-in scene lighting rigs scaled to the target frame dimensions. */
export function presetLights(
  name: LightPresetName,
  frame = 0,
  options: PresetOptions = {},
): Light[] {
  const w = options.width ?? 1920;
  const h = options.height ?? 1080;
  const sx = w / 1920;
  const sy = h / 1080;
  const scale = (sx + sy) * 0.5;
  const floorY = options.floorY ?? Math.round(940 * sy);
  const accent: Rgb = options.accent ?? [57, 208, 255];
  const secondary: Rgb = options.secondary ?? [255, 47, 142];

  const pt = (x: number, y: number, height: number, radius: number) => ({
    x: x * sx,
    y: y * sy,
    height: height * scale,
    radius: radius * scale,
  });

  switch (name) {
    case 'studio':
      return [
        { ...pt(380, -260, 620, 6000), color: [255, 238, 204], power: 1, shadowStretch: 0.15 },
        { ...pt(2300, 260, 60, 4000), color: [190, 214, 255], power: 0.8, shadowStretch: 0.2 },
      ];
    case 'sunset':
      return [
        { ...pt(-700, 420, 460, 1e5), color: [255, 160, 78], power: 1.15, shadowStretch: 0.24 },
        { ...pt(2300, 200, 900, 1e5), color: [104, 128, 206], power: 0.65, shadow: 0 },
      ];
    case 'morning':
      return [
        { ...pt(2500, 60, 460, 1e5), color: [255, 226, 178], power: 1, shadowStretch: 0.24 },
        { ...pt(-400, 100, 900, 1e5), color: [170, 200, 240], power: 0.55, shadow: 0 },
      ];
    case 'moonlight':
      return [
        { ...pt(260, -240, 420, 4000), color: [126, 164, 255], power: 1.1, shadowStretch: 0.2 },
        { ...pt(2300, 700, 330, 900), color: [255, 192, 112], power: 0.4, shadow: 0.5 },
      ];
    case 'campfire':
      return [
        {
          x: 960 * sx,
          y: floorY - 60 * sy,
          height: 380 * scale,
          radius: 1050 * scale,
          color: [255, 132, 44],
          power: 1,
          flicker: 'fire',
          shadowStretch: 0.26,
        },
        { ...pt(960, -700, 900, 1e5), color: [74, 96, 168], power: 0.6, shadow: 0 },
      ];
    case 'candles':
      return [
        {
          ...pt(420, 600, 300, 1050),
          color: [255, 168, 84],
          power: 0.7,
          flicker: 'fire',
          phase: 1,
        },
        {
          ...pt(1560, 620, 300, 1050),
          color: [255, 168, 84],
          power: 0.6,
          flicker: 'fire',
          phase: 9,
        },
      ];
    case 'stage':
      return [
        { ...pt(960, -420, 300, 6000), color: [255, 238, 204], power: 1.15, shadowStretch: 0.15 },
        { ...pt(-300, 900, 900, 1e5), color: [150, 60, 50], power: 0.5, shadow: 0 },
      ];
    case 'interrogation': {
      const swing = Math.sin(frame / 13);
      const lift = Math.cos(frame / 13);
      return [
        {
          ...pt(960 + 430 * swing, -40 + 60 * lift * lift, 260, 900),
          color: [255, 222, 160],
          power: 1.35,
          shadowStretch: 0.22,
        },
      ];
    }
    case 'police':
      return [
        {
          ...pt(-160, 420, 240, 640),
          color: [255, 36, 48],
          power: 2.3 * (0.12 + beaconPulse(frame, 18, 0)),
          shadow: 0.7,
        },
        {
          ...pt(2080, 420, 240, 640),
          color: [40, 92, 255],
          power: 2.5 * (0.12 + beaconPulse(frame, 18, 0.5)),
          shadow: 0.7,
        },
      ];
    case 'beacon': {
      const a = (frame / 30) * Math.PI * 1.6;
      return [
        {
          ...pt(960 + 1400 * Math.sin(a), 120, 480 + 400 * Math.cos(a), 900),
          color: [255, 158, 40],
          power: 0.7 + 1.1 * clamp(Math.cos(a) * 0.5 + 0.6, 0, 1),
          shadow: 0.8,
        },
        { ...pt(960, -500, 900, 1e5), color: [120, 150, 190], power: 0.5, shadow: 0 },
      ];
    }
    case 'tv':
      return [
        {
          ...pt(960, 1060, 560, 640),
          color: [140, 186, 255],
          power: 1.2 * (0.62 + 0.38 * hash01(Math.floor(frame / 4))),
          shadow: 0.7,
        },
      ];
    case 'lightning': {
      const t = ((frame % 74) + 74) % 74;
      const flash = t < 2 ? 1 : t < 5 ? 0.25 : t < 7 ? 0.9 : Math.exp(-(t - 7) / 5) * 0.8;
      return [
        { ...pt(1900, -300, 420, 4000), color: [196, 214, 255], power: 1.7 * flash },
        { ...pt(-200, 100, 900, 1e5), color: [80, 100, 160], power: 0.55, shadow: 0 },
      ];
    }
    case 'neon':
      return [
        { ...pt(-220, 360, 260, 640), color: secondary, power: 1.5, flicker: 'lamp', shadow: 0.7 },
        { ...pt(2140, 420, 260, 640), color: accent, power: 1.4, shadow: 0.7 },
      ];
    case 'gold':
      return [
        { ...pt(300, 200, 330, 900), color: [255, 202, 128], power: 1.25 },
        { ...pt(1640, 180, 330, 900), color: [255, 192, 112], power: 1.0 },
      ];
  }
}
