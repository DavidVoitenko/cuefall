export interface PlayerOptions {
  fps: number;
  duration: number;
  onFrame(frame: number, prevFrame: number): void;
  onPlayStateChange(playing: boolean): void;
}

export interface Player {
  play(): void;
  pause(): void;
  toggle(): void;
  isPlaying(): boolean;
  getFrame(): number;
  setFrame(frame: number): void;
  step(delta: number): void;
  setTiming(duration: number, fps: number): void;
  destroy(): void;
}

export interface SolveScheduler<T> {
  schedule(input: T): void;
  runNow(input: T): void;
  cancel(): void;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Coalesces rapid cue drags so the solver runs at most once per animation frame (latest wins). */
export function createSolveScheduler<T>(run: (input: T) => void): SolveScheduler<T> {
  let rafId = 0;
  let pending: T | null = null;
  let hasPending = false;

  const flush = (): void => {
    rafId = 0;
    if (!hasPending) return;
    const next = pending as T;
    pending = null;
    hasPending = false;
    run(next);
  };

  return {
    schedule(input) {
      pending = input;
      hasPending = true;
      if (!rafId) rafId = requestAnimationFrame(flush);
    },
    runNow(input) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      pending = null;
      hasPending = false;
      run(input);
    },
    cancel() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      pending = null;
      hasPending = false;
    },
  };
}

export function createPlayer(options: PlayerOptions): Player {
  let fps = options.fps;
  let duration = options.duration;
  let frame = 0;
  let playing = false;
  let rafId = 0;
  let lastTs = 0;

  const tick = (): void => {
    if (!playing) return;
    const now = Date.now();
    const dtSec = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
    lastTs = now;
    const prev = frame;
    frame = (frame + dtSec * fps) % Math.max(1, duration);
    options.onFrame(frame, prev);
    rafId = requestAnimationFrame(tick);
  };

  const setPlaying = (next: boolean): void => {
    if (playing === next) return;
    playing = next;
    options.onPlayStateChange(playing);
    if (playing) {
      lastTs = Date.now();
      rafId = requestAnimationFrame(tick);
    } else if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const wrap = (value: number): number => {
    const span = Math.max(1, duration);
    return ((value % span) + span) % span;
  };

  return {
    play: () => setPlaying(true),
    pause: () => setPlaying(false),
    toggle: () => setPlaying(!playing),
    isPlaying: () => playing,
    getFrame: () => frame,
    setFrame(next) {
      const prev = frame;
      frame = Math.min(duration, Math.max(0, next));
      options.onFrame(frame, prev);
    },
    step(delta) {
      setPlaying(false);
      const prev = frame;
      frame = wrap(Math.round(frame) + delta);
      options.onFrame(frame, prev);
    },
    setTiming(nextDuration, nextFps) {
      duration = Math.max(1, nextDuration);
      fps = Math.max(1, nextFps);
      if (frame > duration) frame = 0;
    },
    destroy() {
      setPlaying(false);
    },
  };
}
