import type { Cues } from '../src';
import type { SceneHit } from './scenes';

export interface TimelineCallbacks {
  onSeek(frame: number): void;
  onCueChange(name: string, frame: number): void;
}

export interface TimelineControl {
  configure(
    duration: number,
    cues: Readonly<Cues>,
    landed: Readonly<Record<string, number>>,
    hits: readonly SceneHit[],
  ): void;
  updateSolved(
    cues: Readonly<Cues>,
    landed: Readonly<Record<string, number>>,
    hits: readonly SceneHit[],
  ): void;
  setFrame(frame: number): void;
  isAnyHitActive(): boolean;
}

interface FlagEntry {
  readonly name: string;
  readonly button: HTMLButtonElement;
  frame: number;
  landed: number;
}

function pct(frame: number, duration: number): string {
  const ratio = Math.min(1, Math.max(0, frame / Math.max(1, duration)));
  return `${(ratio * 100).toFixed(3)}%`;
}

function cueBounds(duration: number): readonly [number, number] {
  return duration > 4 ? [2, duration - 2] : [0, Math.max(0, duration)];
}

function renderTicks(host: HTMLElement, duration: number): void {
  host.replaceChildren();
  const step = duration > 140 ? 20 : 10;
  for (let f = 0; f <= duration; f += step) {
    const tick = document.createElement('div');
    tick.className = 'tl-tick';
    tick.style.left = pct(f, duration);
    if (f % (step * 3) === 0 || f === 0) {
      const label = document.createElement('span');
      label.className = 'tl-tick-label';
      label.textContent = String(f);
      tick.append(label);
    }
    host.append(tick);
  }
}

function renderHits(host: HTMLElement, duration: number, hits: readonly SceneHit[]): void {
  host.replaceChildren();
  const buckets = new Map<number, number>();
  for (let i = 0; i < hits.length; i++) {
    const f = Math.round(hits[i].frame);
    if (f < 0 || f > duration) continue;
    const prev = buckets.get(f) ?? 0;
    if (hits[i].impulse > prev) buckets.set(f, hits[i].impulse);
  }
  for (const [f, impulse] of buckets) {
    const bar = document.createElement('div');
    bar.className = 'tl-hit';
    bar.style.left = pct(f, duration);
    const heightPct = Math.min(82, Math.max(14, (impulse / 48) * 82));
    bar.style.height = `${heightPct.toFixed(0)}%`;
    host.append(bar);
  }
}

export function createTimeline(
  container: HTMLElement,
  callbacks: TimelineCallbacks,
): TimelineControl {
  const flagsLane = document.createElement('div');
  flagsLane.className = 'tl-flags';

  const track = document.createElement('div');
  track.className = 'tl-track';

  const ticksHost = document.createElement('div');
  ticksHost.className = 'tl-ticks';

  const hitsHost = document.createElement('div');
  hitsHost.className = 'tl-hits';

  const playhead = document.createElement('div');
  playhead.className = 'tl-playhead';

  track.append(ticksHost, hitsHost, playhead);
  container.replaceChildren(flagsLane, track);

  let duration = 120;
  let currentFrame = 0;
  let anyHitActive = false;
  let flags: FlagEntry[] = [];

  const frameFromClientX = (clientX: number): number => {
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(ratio * duration);
  };

  let scrubbing = false;
  track.addEventListener('pointerdown', (e) => {
    scrubbing = true;
    track.setPointerCapture(e.pointerId);
    callbacks.onSeek(frameFromClientX(e.clientX));
  });
  track.addEventListener('pointermove', (e) => {
    if (!scrubbing) return;
    callbacks.onSeek(frameFromClientX(e.clientX));
  });
  const endScrub = (e: PointerEvent): void => {
    if (!scrubbing) return;
    scrubbing = false;
    if (track.hasPointerCapture(e.pointerId)) track.releasePointerCapture(e.pointerId);
  };
  track.addEventListener('pointerup', endScrub);
  track.addEventListener('pointercancel', endScrub);

  const paintFlag = (entry: FlagEntry): void => {
    const [minFrame, maxFrame] = cueBounds(duration);
    const rounded = Math.round(entry.frame);
    entry.button.textContent = `${entry.name} ${rounded}`;
    entry.button.style.left = pct(entry.frame, duration);
    entry.button.setAttribute('aria-valuemin', String(minFrame));
    entry.button.setAttribute('aria-valuemax', String(maxFrame));
    entry.button.setAttribute('aria-valuenow', String(rounded));
    entry.button.setAttribute('aria-valuetext', `frame ${rounded} of ${duration}`);
  };

  const syncFlags = (frame: number): void => {
    anyHitActive = false;
    for (let i = 0; i < flags.length; i++) {
      const entry = flags[i];
      const hit = Math.abs(frame - entry.landed) < 1.6;
      entry.button.classList.toggle('is-hit', hit);
      if (hit) anyHitActive = true;
    }
  };

  const buildFlag = (name: string, frame: number, landed: number): FlagEntry => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cue-flag';
    button.dataset.cue = name;
    button.setAttribute('role', 'slider');
    button.setAttribute('aria-orientation', 'horizontal');
    button.setAttribute('aria-label', `Cue ${name}`);

    const entry: FlagEntry = { name, button, frame, landed };
    paintFlag(entry);

    let dragging = false;
    button.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      dragging = true;
      button.focus();
      button.classList.add('is-dragging');
      button.setPointerCapture(e.pointerId);
    });
    button.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const [minFrame, maxFrame] = cueBounds(duration);
      const next = Math.min(maxFrame, Math.max(minFrame, frameFromClientX(e.clientX)));
      if (next === entry.frame) return;
      entry.frame = next;
      paintFlag(entry);
      callbacks.onCueChange(name, next);
    });
    const endDrag = (e: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      button.classList.remove('is-dragging');
      if (button.hasPointerCapture(e.pointerId)) button.releasePointerCapture(e.pointerId);
    };
    button.addEventListener('pointerup', endDrag);
    button.addEventListener('pointercancel', endDrag);

    button.addEventListener('keydown', (e) => {
      const [minFrame, maxFrame] = cueBounds(duration);
      const step = e.shiftKey ? 5 : 1;
      let next: number | null = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.round(entry.frame) + step;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown')
        next = Math.round(entry.frame) - step;
      else if (e.key === 'PageUp') next = Math.round(entry.frame) + 10;
      else if (e.key === 'PageDown') next = Math.round(entry.frame) - 10;
      else if (e.key === 'Home') next = minFrame;
      else if (e.key === 'End') next = maxFrame;
      if (next === null) return;

      e.preventDefault();
      e.stopPropagation();
      const clamped = Math.min(maxFrame, Math.max(minFrame, next));
      if (clamped === entry.frame) return;
      entry.frame = clamped;
      paintFlag(entry);
      callbacks.onCueChange(name, clamped);
    });

    return entry;
  };

  return {
    configure(nextDuration, cues, landed, hits) {
      duration = Math.max(1, nextDuration);
      renderTicks(ticksHost, duration);
      renderHits(hitsHost, duration, hits);
      flagsLane.replaceChildren();
      flags = Object.entries(cues).map(([name, frame]) => {
        const entry = buildFlag(name, frame, landed[name] ?? frame);
        flagsLane.append(entry.button);
        return entry;
      });
      syncFlags(currentFrame);
    },
    updateSolved(cues, landed, hits) {
      renderHits(hitsHost, duration, hits);
      for (const entry of flags) {
        if (cues[entry.name] !== undefined) entry.frame = cues[entry.name];
        entry.landed = landed[entry.name] ?? entry.frame;
        paintFlag(entry);
      }
      syncFlags(currentFrame);
    },
    setFrame(frame) {
      currentFrame = frame;
      playhead.style.left = pct(frame, duration);
      syncFlags(frame);
    },
    isAnyHitActive: () => anyHitActive,
  };
}
