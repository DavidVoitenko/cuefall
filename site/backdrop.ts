import {
  clamp,
  drawLightPool,
  filmGrainTile,
  type Light,
  type Rgb,
  type SpriteSource,
} from '../src';

export type BackdropName =
  'cobalt' | 'vermilion' | 'mustard' | 'bottle-green' | 'dusty-rose' | 'turquoise' | 'plum';

export type Scratch2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface ScratchSurface {
  readonly canvas: SpriteSource;
  readonly ctx: Scratch2D;
}

export interface BackdropTheme {
  readonly name: BackdropName;
  readonly wallTop: string;
  readonly wallMid: string;
  readonly cove: string;
  readonly floorNear: string;
  readonly floorFront: string;
  readonly vignette: Rgb;
  readonly shadow: Rgb;
  readonly dust: Rgb;
  readonly crumb: Rgb;
}

export const BACKDROPS: Readonly<Record<BackdropName, BackdropTheme>> = {
  cobalt: {
    name: 'cobalt',
    wallTop: '#173363',
    wallMid: '#204582',
    cove: '#264f92',
    floorNear: '#3362ae',
    floorFront: '#285294',
    vignette: [9, 20, 44],
    shadow: [10, 22, 46],
    dust: [222, 212, 194],
    crumb: [148, 134, 114],
  },
  vermilion: {
    name: 'vermilion',
    wallTop: '#96281f',
    wallMid: '#b33428',
    cove: '#be3b2e',
    floorNear: '#cf4c3c',
    floorFront: '#b83c2e',
    vignette: [66, 14, 12],
    shadow: [58, 13, 11],
    dust: [236, 198, 142],
    crumb: [176, 128, 56],
  },
  mustard: {
    name: 'mustard',
    wallTop: '#a67918',
    wallMid: '#c29223',
    cove: '#cc9c2b',
    floorNear: '#dca93a',
    floorFront: '#c79528',
    vignette: [74, 49, 8],
    shadow: [68, 45, 9],
    dust: [220, 212, 196],
    crumb: [132, 126, 118],
  },
  'bottle-green': {
    name: 'bottle-green',
    wallTop: '#143b2d',
    wallMid: '#1c4e3c',
    cove: '#225945',
    floorNear: '#2c6c54',
    floorFront: '#225844',
    vignette: [7, 24, 18],
    shadow: [8, 26, 19],
    dust: [204, 212, 204],
    crumb: [118, 126, 120],
  },
  'dusty-rose': {
    name: 'dusty-rose',
    wallTop: '#996066',
    wallMid: '#b2767d',
    cove: '#bc8087',
    floorNear: '#cc9198',
    floorFront: '#b87d84',
    vignette: [70, 34, 40],
    shadow: [64, 32, 38],
    dust: [232, 214, 212],
    crumb: [154, 124, 120],
  },
  turquoise: {
    name: 'turquoise',
    wallTop: '#11656e',
    wallMid: '#187c86',
    cove: '#1e8893',
    floorNear: '#2b9aa6',
    floorFront: '#208690',
    vignette: [6, 39, 45],
    shadow: [7, 42, 48],
    dust: [212, 228, 228],
    crumb: [122, 148, 148],
  },
  plum: {
    name: 'plum',
    wallTop: '#381b33',
    wallMid: '#4a2544',
    cove: '#532b4c',
    floorNear: '#62355a',
    floorFront: '#51294a',
    vignette: [22, 8, 20],
    shadow: [20, 7, 18],
    dust: [224, 212, 218],
    crumb: [142, 124, 134],
  },
};

export function createScratchSurface(
  width: number,
  height: number,
  refCanvas?: object,
): ScratchSurface | null {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (ctx) return { canvas, ctx };
  }
  if (refCanvas && typeof refCanvas.constructor === 'function') {
    try {
      const Ctor = refCanvas.constructor as new (
        cw: number,
        ch: number,
      ) => {
        readonly width: number;
        readonly height: number;
        getContext(kind: '2d'): Scratch2D | null;
      };
      const canvas = new Ctor(w, h);
      const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (ctx) return { canvas: canvas as unknown as SpriteSource, ctx };
    } catch {
      return null;
    }
  }
  return null;
}

const backdropCache = new Map<string, SpriteSource>();
let grainSurfaceCache: ScratchSurface | null | undefined;

function getGrainSurface(refCanvas?: object): ScratchSurface | null {
  if (grainSurfaceCache !== undefined) return grainSurfaceCache;
  const tile = filmGrainTile(192);
  const surf = createScratchSurface(tile.width, tile.height, refCanvas);
  if (!surf) {
    grainSurfaceCache = null;
    return null;
  }
  surf.ctx.putImageData(tile, 0, 0);
  grainSurfaceCache = surf;
  return surf;
}

function paintPaperSweep(
  ctx: Scratch2D,
  theme: BackdropTheme,
  width: number,
  height: number,
  floorY: number,
  refCanvas?: object,
): void {
  const coveStart = clamp((floorY - 135) / height, 0.55, 0.84);
  const coveMid = clamp((floorY - 40) / height, coveStart + 0.03, 0.9);
  const floorStart = clamp((floorY + 14) / height, coveMid + 0.02, 0.96);

  // Single continuous seamless paper sheet bending smoothly from vertical wall into floor.
  const sweep = ctx.createLinearGradient(0, 0, 0, height);
  sweep.addColorStop(0, theme.wallTop);
  sweep.addColorStop(0.56, theme.wallMid);
  sweep.addColorStop(coveStart, theme.wallMid);
  sweep.addColorStop(coveMid, theme.cove);
  sweep.addColorStop(floorStart, theme.floorNear);
  sweep.addColorStop(1, theme.floorFront);
  ctx.fillStyle = sweep;
  ctx.fillRect(0, 0, width, height);

  // Subtle tonal roll along the curved paper cove so there is never a hard horizon seam.
  const [vr, vg, vb] = theme.vignette;
  const bend = ctx.createLinearGradient(0, floorY - 110, 0, floorY + 34);
  bend.addColorStop(0, `rgba(${vr},${vg},${vb},0)`);
  bend.addColorStop(0.58, `rgba(${vr},${vg},${vb},0.10)`);
  bend.addColorStop(0.84, `rgba(${vr},${vg},${vb},0.04)`);
  bend.addColorStop(1, `rgba(${vr},${vg},${vb},0)`);
  ctx.fillStyle = bend;
  ctx.fillRect(0, floorY - 110, width, 144);

  // Soft studio key pool from upper left.
  ctx.save();
  const keyX = width * 0.28;
  const keyY = height * 0.17;
  const keyR = width * 0.64;
  const keySoft = ctx.createRadialGradient(keyX, keyY, 20, keyX, keyY, keyR);
  keySoft.addColorStop(0, 'rgba(255, 250, 240, 0.34)');
  keySoft.addColorStop(0.45, 'rgba(255, 248, 236, 0.14)');
  keySoft.addColorStop(1, 'rgba(255, 248, 236, 0)');
  ctx.globalCompositeOperation = 'soft-light';
  ctx.fillStyle = keySoft;
  ctx.fillRect(0, 0, width, height);

  const keyWarm = ctx.createRadialGradient(keyX, keyY, 20, keyX, keyY, keyR * 0.82);
  keyWarm.addColorStop(0, 'rgba(255, 252, 244, 0.15)');
  keyWarm.addColorStop(0.5, 'rgba(255, 250, 240, 0.05)');
  keyWarm.addColorStop(1, 'rgba(255, 250, 240, 0)');
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = keyWarm;
  ctx.fillRect(0, 0, width, height);

  // Gentle floor sheen catching overhead key bounce across the horizontal paper.
  const floorPool = ctx.createRadialGradient(
    width * 0.44,
    floorY + 55,
    30,
    width * 0.44,
    floorY + 55,
    width * 0.56,
  );
  floorPool.addColorStop(0, 'rgba(255, 250, 242, 0.13)');
  floorPool.addColorStop(0.6, 'rgba(255, 250, 242, 0.04)');
  floorPool.addColorStop(1, 'rgba(255, 250, 242, 0)');
  ctx.fillStyle = floorPool;
  ctx.fillRect(0, floorY - 30, width, height - floorY + 30);

  // Chromatic vignette tinted in the paper's own dark value.
  ctx.save();
  ctx.translate(width * 0.5, height * 0.48);
  ctx.scale(width * 0.64, height * 0.68);
  const vig = ctx.createRadialGradient(0, 0, 0.54, 0, 0, 1.15);
  vig.addColorStop(0, `rgba(${vr},${vg},${vb},0)`);
  vig.addColorStop(0.75, `rgba(${vr},${vg},${vb},0.16)`);
  vig.addColorStop(1, `rgba(${vr},${vg},${vb},0.36)`);
  ctx.fillStyle = vig;
  ctx.fillRect(-1.5, -1.5, 3, 3);
  ctx.restore();

  // Barely perceptible paper tooth grain.
  const grain = getGrainSurface(refCanvas);
  if (grain && typeof ctx.createPattern === 'function') {
    const pattern = ctx.createPattern(grain.canvas, 'repeat');
    if (pattern) {
      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = 0.055;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
    }
  }
  ctx.restore();
}

export function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  name: BackdropName,
  width: number,
  height: number,
  floorY: number,
  lights: readonly Light[],
  frame: number,
): void {
  const theme = BACKDROPS[name];
  const key = `${name}:${width}x${height}:${floorY}`;
  let cached = backdropCache.get(key);
  if (!cached) {
    const surf = createScratchSurface(width, height, ctx.canvas);
    if (surf) {
      paintPaperSweep(surf.ctx, theme, width, height, floorY, ctx.canvas);
      cached = surf.canvas;
      backdropCache.set(key, cached);
    }
  }

  if (cached) {
    ctx.drawImage(cached, 0, 0, width, height);
  } else {
    paintPaperSweep(ctx, theme, width, height, floorY, ctx.canvas);
  }

  if (lights[0]) {
    drawLightPool(ctx, lights[0], { frame, floorY, opacity: 0.14, mode: 'floor' });
  }
}
