import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from 'react';
import {
  cancelRender,
  continueRender,
  delayRender,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { solve, type Cues, type Rig, type Simulation } from '../core';
import type { Light } from '../light';
import {
  createPainter,
  type DebrisConfig,
  type MotionBlurConfig,
  type ShadowConfig,
  type ShakeConfig,
  type SpriteSource,
} from '../paint';

export interface CueStageProps {
  rig: Rig | Rig[];
  cues: Cues;
  /** Map from sprite id to a path under Remotion's public/ directory or a full URL. */
  sprites: Readonly<Record<string, string>>;
  /** Optional pre-solved simulation; when omitted, CueStage solves once in useMemo. */
  simulation?: Simulation;
  width?: number;
  height?: number;
  duration?: number;
  floor?: number;
  lights?: readonly Light[];
  shadow?: boolean | ShadowConfig;
  shake?: boolean | ShakeConfig;
  motionBlur?: boolean | MotionBlurConfig;
  debris?: boolean | DebrisConfig;
  layers?: Readonly<Record<string, number>>;
  shardEdgeColor?: string;
  background?: string;
  onAfterDraw?: (ctx: CanvasRenderingContext2D, simulation: Simulation, frame: number) => void;
  className?: string;
  style?: CSSProperties;
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function resolveAssetUrl(src: string): string {
  if (/^(https?:|data:|blob:)/i.test(src)) return src;
  return staticFile(src);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(
          () => resolve(img),
          () => resolve(img),
        );
      } else {
        resolve(img);
      }
    };
    img.onerror = () => reject(new Error(`Failed to load cuefall sprite: ${src}`));
    img.src = resolveAssetUrl(src);
  });
}

/**
 * Remotion canvas stage for cuefall: solves physics once in useMemo, preloads sprites
 * through delayRender/staticFile, and paints each video frame deterministically.
 */
export function CueStage({
  rig,
  cues,
  sprites,
  simulation,
  width,
  height,
  duration,
  floor,
  lights,
  shadow,
  shake,
  motionBlur,
  debris,
  layers,
  shardEdgeColor,
  background,
  onAfterDraw,
  className,
  style,
}: CueStageProps): ReactElement {
  const frame = useCurrentFrame();
  const video = useVideoConfig();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loadedSprites, setLoadedSprites] = useState<Readonly<Record<string, SpriteSource>> | null>(
    null,
  );

  const stageWidth = width ?? video.width;
  const stageHeight = height ?? video.height;
  const stageDuration = duration ?? video.durationInFrames;
  const stageFloor = floor ?? (stageHeight === 1080 ? 946 : Math.round(stageHeight * 0.875));

  const cueKey = JSON.stringify(cues);
  const sim = useMemo(() => {
    if (simulation) return simulation;
    const resolvedCues: Cues = JSON.parse(cueKey);
    return solve({
      rig,
      cues: resolvedCues,
      duration: stageDuration,
      width: stageWidth,
      height: stageHeight,
      floor: stageFloor,
    });
  }, [simulation, rig, cueKey, stageDuration, stageWidth, stageHeight, stageFloor]);

  const spriteEntriesKey = JSON.stringify(
    Object.entries(sprites).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

  useEffect(() => {
    const entries: [string, string][] = JSON.parse(spriteEntriesKey);
    if (entries.length === 0) {
      setLoadedSprites({});
      return;
    }

    let cancelled = false;
    let settled = false;
    const handle = delayRender('Loading cuefall sprites');
    const release = () => {
      if (settled) return;
      settled = true;
      continueRender(handle);
    };

    Promise.all(entries.map(async ([id, src]) => [id, await loadImage(src)] as const)).then(
      (pairs) => {
        if (cancelled) return;
        const map: Record<string, SpriteSource> = {};
        for (const [id, img] of pairs) {
          map[id] = img;
        }
        setLoadedSprites(map);
        release();
      },
      (err: unknown) => {
        if (cancelled || settled) return;
        settled = true;
        cancelRender(err instanceof Error ? err : new Error(String(err)));
      },
    );

    return () => {
      cancelled = true;
      release();
    };
  }, [spriteEntriesKey]);

  const painter = useMemo(() => {
    if (!loadedSprites) return null;
    return createPainter({
      sprites: loadedSprites,
      floor: stageFloor,
      lights,
      shadow,
      shake,
      motionBlur,
      debris,
      layers,
      shardEdgeColor,
    });
  }, [
    loadedSprites,
    stageFloor,
    lights,
    shadow,
    shake,
    motionBlur,
    debris,
    layers,
    shardEdgeColor,
  ]);

  useIsomorphicLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !painter) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, stageWidth, stageHeight);
    if (background) {
      ctx.save();
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, stageWidth, stageHeight);
      ctx.restore();
    }
    painter.draw(ctx, sim, frame);
    onAfterDraw?.(ctx, sim, frame);
  }, [painter, sim, frame, stageWidth, stageHeight, background, onAfterDraw]);

  return (
    <canvas
      ref={canvasRef}
      width={stageWidth}
      height={stageHeight}
      className={className}
      style={{
        display: 'block',
        width: stageWidth,
        height: stageHeight,
        ...style,
      }}
    />
  );
}
