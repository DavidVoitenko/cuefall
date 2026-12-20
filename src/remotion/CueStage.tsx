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

export interface ImageLoadTask {
  readonly promise: Promise<SpriteSource>;
  abort(): void;
}

export interface SpriteLoadCallbacks {
  onLoaded(sprites: Readonly<Record<string, SpriteSource>>): void;
  delayRender?: (label?: string) => number;
  continueRender?: (handle: number) => void;
  cancelRender?: (err: unknown) => void;
  loadImage?: (src: string) => ImageLoadTask;
}

export interface SpriteLoadHandle {
  /** Releases the delayRender handle after the loaded sprites have painted onto the canvas. */
  finishPaint(): void;
  /** Detaches all pending image listeners and releases the delayRender handle. */
  cancel(): void;
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function resolveAssetUrl(src: string): string {
  if (/^(https?:|data:|blob:)/i.test(src)) return src;
  return staticFile(src);
}

function loadSpriteImage(src: string): ImageLoadTask {
  let img: HTMLImageElement | null = null;
  let aborted = false;
  const cleanup = (): void => {
    if (!img) return;
    img.onload = null;
    img.onerror = null;
  };
  const promise = new Promise<SpriteSource>((resolve, reject) => {
    let url: string;
    try {
      url = resolveAssetUrl(src);
      img = new Image();
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    const target = img;
    target.crossOrigin = 'anonymous';
    target.onload = () => {
      cleanup();
      if (aborted) return;
      if (typeof target.decode === 'function') {
        target.decode().then(
          () => {
            if (!aborted) resolve(target);
          },
          () => {
            if (!aborted) resolve(target);
          },
        );
      } else {
        resolve(target);
      }
    };
    target.onerror = () => {
      cleanup();
      if (aborted) return;
      reject(new Error(`Failed to load cuefall sprite: ${src}`));
    };
    target.src = url;
  });
  return {
    promise,
    abort() {
      aborted = true;
      cleanup();
    },
  };
}

/**
 * Loads stage sprites under a Remotion delayRender handle that is guaranteed to settle
 * exactly once: after canvas paint, on load error (alongside cancelRender), or on cancel.
 */
export function startSpriteLoad(
  entries: readonly (readonly [string, string])[],
  callbacks: SpriteLoadCallbacks,
): SpriteLoadHandle {
  const delay = callbacks.delayRender ?? delayRender;
  const cont = callbacks.continueRender ?? continueRender;
  const cancel = callbacks.cancelRender ?? cancelRender;
  const load = callbacks.loadImage ?? loadSpriteImage;

  const handle = delay('Loading cuefall sprites');
  let cancelled = false;
  let settled = false;
  const release = (): void => {
    if (settled) return;
    settled = true;
    cont(handle);
  };

  const tasks: { id: string; task: ImageLoadTask }[] = [];
  const abortAll = (): void => {
    for (const { task } of tasks) task.abort();
  };
  const fail = (err: unknown): void => {
    abortAll();
    if (cancelled) return;
    const error = err instanceof Error ? err : new Error(String(err));
    try {
      cancel(error);
    } catch {
      // Remotion's cancelRender() always throws after recording the render error.
    } finally {
      release();
    }
  };

  try {
    for (const [id, src] of entries) {
      tasks.push({ id, task: load(src) });
    }
  } catch (err) {
    fail(err);
    return {
      finishPaint: release,
      cancel() {
        cancelled = true;
        abortAll();
        release();
      },
    };
  }

  Promise.all(tasks.map(async ({ id, task }) => [id, await task.promise] as const)).then(
    (pairs) => {
      if (cancelled) return;
      const map: Record<string, SpriteSource> = {};
      for (const [id, img] of pairs) map[id] = img;
      callbacks.onLoaded(map);
    },
    fail,
  );

  return {
    finishPaint: release,
    cancel() {
      cancelled = true;
      abortAll();
      release();
    },
  };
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
  const pendingLoadRef = useRef<{ key: string; handle: SpriteLoadHandle } | null>(null);
  const [loaded, setLoaded] = useState<{
    key: string;
    sprites: Readonly<Record<string, SpriteSource>>;
  } | null>(null);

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
      setLoaded({ key: spriteEntriesKey, sprites: {} });
      return;
    }

    const loadHandle = startSpriteLoad(entries, {
      onLoaded(map) {
        setLoaded({ key: spriteEntriesKey, sprites: map });
      },
    });
    pendingLoadRef.current = { key: spriteEntriesKey, handle: loadHandle };

    return () => {
      if (pendingLoadRef.current?.handle === loadHandle) {
        pendingLoadRef.current = null;
      }
      loadHandle.cancel();
    };
  }, [spriteEntriesKey]);

  const loadedSprites = loaded && loaded.key === spriteEntriesKey ? loaded.sprites : null;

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
    if (!painter) return;
    try {
      const ctx = canvasRef.current?.getContext('2d');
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
    } finally {
      if (pendingLoadRef.current?.key === spriteEntriesKey) {
        pendingLoadRef.current.handle.finishPaint();
        pendingLoadRef.current = null;
      }
    }
  }, [painter, sim, frame, stageWidth, stageHeight, background, onAfterDraw, spriteEntriesKey]);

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
