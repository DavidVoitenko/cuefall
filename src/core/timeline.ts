export const MAX_STRETCH = 2.3;
export const MIN_STRETCH = 1 / MAX_STRETCH;

export interface CueAnchor {
  cue: string;
  frame: number;
  time: number;
}

export interface Timeline {
  anchors: CueAnchor[];
  stretch: number;
}

export interface TimelineEvaluation {
  valid: boolean;
  score: number;
  timeline: Timeline;
  missing: string[];
  failedCue?: {
    cue: string;
    targetFrame: number;
    minFrame: number;
    maxFrame: number;
    reason: 'stretch' | 'order';
    prevCue?: string;
  };
}

/**
 * Evaluates how well simulated event times align with target cue frames.
 * Time runs at 1x before the first cue and after the last cue, and stretches
 * linearly only between consecutive cue hits, never across a hit.
 */
export function buildTimeline(
  cueEntries: readonly [string, number][],
  eventTimes: Record<string, number | undefined>,
  duration: number,
  maxStretch = MAX_STRETCH,
): TimelineEvaluation {
  const minStretch = 1 / maxStretch;
  const missing: string[] = [];
  const anchors: CueAnchor[] = [];
  let score = 0;
  let maxDeviation = 0;
  let dominantStretch = 1;
  let failedCue: TimelineEvaluation['failedCue'];

  for (const [cue, targetFrame] of cueEntries) {
    const t = eventTimes[cue];
    if (t === undefined || !Number.isFinite(t)) {
      missing.push(cue);
      score += 100;
      continue;
    }

    if (anchors.length > 0) {
      const prev = anchors[anchors.length - 1];
      const df = targetFrame - prev.frame;
      const dt = t - prev.time;

      if (df === 0) {
        if (Math.abs(dt) > 0.5) {
          score += 50 + Math.abs(dt);
          failedCue ??=
            dt < 0
              ? {
                  cue,
                  targetFrame,
                  minFrame: prev.frame,
                  maxFrame: prev.frame,
                  reason: 'order',
                  prevCue: prev.cue,
                }
              : {
                  cue,
                  targetFrame,
                  minFrame: Math.max(0, Math.ceil(prev.frame + dt * minStretch)),
                  maxFrame: Math.min(duration, Math.floor(prev.frame + dt * maxStretch)),
                  reason: 'stretch',
                  prevCue: prev.cue,
                };
        }
        continue;
      }

      if (dt <= 0) {
        score += 50 + Math.abs(dt) + 1;
        failedCue ??= {
          cue,
          targetFrame,
          minFrame: prev.frame,
          maxFrame: prev.frame,
          reason: 'order',
          prevCue: prev.cue,
        };
        continue;
      }

      const stretch = df / dt;
      const deviation = stretch >= 1 ? stretch - 1 : 1 / stretch - 1;
      score += deviation;
      if (deviation > maxDeviation) {
        maxDeviation = deviation;
        dominantStretch = stretch;
      }
      if (stretch > maxStretch || stretch < minStretch) {
        score += 10 + deviation;
        failedCue ??= {
          cue,
          targetFrame,
          minFrame: Math.max(0, Math.ceil(prev.frame + dt * minStretch)),
          maxFrame: Math.min(duration, Math.floor(prev.frame + dt * maxStretch)),
          reason: 'stretch',
          prevCue: prev.cue,
        };
      }
    }

    anchors.push({ cue, frame: targetFrame, time: t });
  }

  const valid = missing.length === 0 && failedCue === undefined;
  return {
    valid,
    score,
    timeline: { anchors, stretch: dominantStretch },
    missing,
    failedCue,
  };
}

/** Maps an output video frame to simulated physics time. */
export function simTimeAt(timeline: Timeline, frame: number): number {
  const { anchors } = timeline;
  if (anchors.length === 0) return Math.max(0, frame);
  if (frame <= anchors[0].frame) {
    return Math.max(0, anchors[0].time + (frame - anchors[0].frame));
  }
  let i = anchors.length - 1;
  while (i > 0 && anchors[i].frame > frame) i--;
  const a = anchors[i];
  const b = anchors[i + 1];
  if (!b) return a.time + (frame - a.frame);
  const frac = (frame - a.frame) / (b.frame - a.frame);
  return a.time + frac * (b.time - a.time);
}

/** Exact inverse of simTimeAt: maps simulated physics time to an output frame. */
export function frameAtSimTime(timeline: Timeline, time: number): number {
  const { anchors } = timeline;
  if (anchors.length === 0) return time;
  if (time <= anchors[0].time) {
    return anchors[0].frame + (time - anchors[0].time);
  }
  let i = anchors.length - 1;
  while (i > 0 && anchors[i].time > time) i--;
  const a = anchors[i];
  const b = anchors[i + 1];
  if (!b) return a.frame + (time - a.time);
  const dt = b.time - a.time;
  const frac = dt > 0 ? (time - a.time) / dt : 0;
  return a.frame + frac * (b.frame - a.frame);
}
