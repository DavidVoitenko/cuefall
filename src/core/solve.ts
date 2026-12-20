import { clamp, lerp, sincos } from './math';
import { MAX_STRETCH, buildTimeline, frameAtSimTime, simTimeAt, type Timeline } from './timeline';
import type {
  BodyState,
  Rig,
  RigContext,
  Rope,
  Simulation,
  SolveOptions,
  SpriteRef,
  Stage,
  Vec2,
} from './types';
import { SUBSTEPS, World } from './world';

const MAX_VARIANT_COMBINATIONS = 64;
const EARLY_STOP_SCORE = 0.04;

interface BodyRecord {
  name: string;
  centroidOffset: Vec2;
  sprite?: SpriteRef;
  spawnStep: number;
  removeStep: number;
}

interface ResolvedRope {
  width: number;
  sprite?: SpriteRef;
  nodes: Rope['nodes'];
  cutTime?: number;
}

interface RunRecording {
  snapshots: Float32Array[];
  bodies: BodyRecord[];
  ropes: ResolvedRope[];
  contacts: World['contacts'];
  eventTimes: Record<string, number | undefined>;
  penalty: number;
}

function expandVariants(rigs: Rig[], ctx: RigContext): number[][] {
  const lists = rigs.map((r) => {
    const v = r.variants?.(ctx);
    return v && v.length > 0 ? v : [0];
  });
  let combos: number[][] = [[]];
  for (const list of lists) {
    const next: number[][] = [];
    for (const prefix of combos) {
      for (const value of list) {
        next.push([...prefix, value]);
        if (next.length >= MAX_VARIANT_COMBINATIONS) return next;
      }
    }
    combos = next;
  }
  return combos;
}

function runCandidate(
  rigs: Rig[],
  variants: number[],
  ctx: RigContext,
  cueEntries: readonly [string, number][],
  maxSimFrames?: number,
): RunRecording {
  const world = new World();
  const stage: Stage = { world, events: {}, penalties: [], ropes: [] };
  for (let i = 0; i < rigs.length; i++) {
    rigs[i].build(stage, ctx, variants[i]);
  }

  const availableCues = Object.keys(stage.events);
  for (const [cue] of cueEntries) {
    if (!Object.prototype.hasOwnProperty.call(stage.events, cue)) {
      const available = availableCues.length > 0 ? availableCues.join(', ') : '(none)';
      throw new Error(`Unknown cue "${cue}". Available cues: ${available}`);
    }
  }

  const snapshots: Float32Array[] = [];
  const spawnStep: number[] = [];
  const removeStep: number[] = [];
  const capture = () => {
    const frame = new Float32Array(world.bodies.length * 3);
    for (let i = 0; i < world.bodies.length; i++) {
      const b = world.bodies[i];
      if (spawnStep[i] === undefined) {
        spawnStep[i] = snapshots.length;
        removeStep[i] = 1e9;
      }
      if (!b.alive && removeStep[i] === 1e9) {
        removeStep[i] = snapshots.length;
      }
      frame[i * 3] = b.x;
      frame[i * 3 + 1] = b.y;
      frame[i * 3 + 2] = b.angle;
    }
    snapshots.push(frame);
  };

  capture();
  const maxFrames =
    maxSimFrames !== undefined
      ? Math.ceil(maxSimFrames)
      : Math.max(420, Math.ceil(ctx.duration * 1.5) + 60);
  let endFrames =
    cueEntries.length === 0 ? Math.min(maxFrames, Math.ceil(ctx.duration) + 2) : maxFrames;
  const lastCueFrame = cueEntries.length > 0 ? cueEntries[cueEntries.length - 1][1] : 0;

  for (let step = 0; step < endFrames * SUBSTEPS; step++) {
    world.stepSubstep();
    capture();
    if (endFrames === maxFrames && step % 8 === 7) {
      let maxEventTime = 0;
      let allFound = true;
      for (const [name] of cueEntries) {
        const t = stage.events[name]?.();
        if (t === undefined) {
          allFound = false;
          break;
        }
        if (t > maxEventTime) maxEventTime = t;
      }
      if (allFound) {
        const tail = Math.max(0, ctx.duration - lastCueFrame);
        endFrames = Math.min(maxFrames, Math.ceil(maxEventTime + tail) + 6);
      }
    }
  }

  const eventTimes: Record<string, number | undefined> = {};
  for (const [name, fn] of Object.entries(stage.events)) {
    eventTimes[name] = fn();
  }
  let penalty = 0;
  for (const fn of stage.penalties) penalty += fn();

  const bodies: BodyRecord[] = world.bodies.map((b, i) => ({
    name: b.name,
    centroidOffset: b.centroidOffset,
    sprite: b.sprite,
    spawnStep: spawnStep[i] ?? 0,
    removeStep: removeStep[i] ?? 1e9,
  }));
  const ropes: ResolvedRope[] = stage.ropes.map((r) => ({
    width: r.width,
    sprite: r.sprite,
    nodes: r.nodes,
    cutTime: r.cutAt?.(),
  }));

  return { snapshots, bodies, ropes, contacts: world.contacts, eventTimes, penalty };
}

function sampleBodyPose(
  recording: RunRecording,
  index: number,
  simTime: number,
): { x: number; y: number; angle: number; visible: boolean } {
  const meta = recording.bodies[index];
  const stepPos = simTime * SUBSTEPS;
  const visible = stepPos >= meta.spawnStep - 1e-4 && stepPos < meta.removeStep;
  const maxIndex = recording.snapshots.length - 1;
  const lastAlive = Math.max(meta.spawnStep, Math.min(meta.removeStep - 1, maxIndex));
  const clamped = clamp(stepPos, meta.spawnStep, lastAlive);
  const k0 = Math.floor(clamped);
  const k1 = Math.min(k0 + 1, lastAlive);
  const frac = k0 === k1 ? 0 : clamped - k0;

  const snapA = recording.snapshots[k0];
  const snapB = recording.snapshots[k1].length > index * 3 ? recording.snapshots[k1] : snapA;
  const offset = index * 3;
  const comX = lerp(snapA[offset], snapB[offset], frac);
  const comY = lerp(snapA[offset + 1], snapB[offset + 1], frac);
  const angle = lerp(snapA[offset + 2], snapB[offset + 2], frac);
  const [s, c] = sincos(angle);
  const [ox, oy] = meta.centroidOffset;
  return {
    x: comX - ox * c + oy * s,
    y: comY - ox * s - oy * c,
    angle,
    visible,
  };
}

function buildSimulation(
  recording: RunRecording,
  timeline: Timeline,
  cueEntries: readonly [string, number][],
  duration: number,
): Simulation {
  const landed: Record<string, number> = {};
  for (const [cue] of cueEntries) {
    const t = recording.eventTimes[cue];
    if (t !== undefined) {
      const f = frameAtSimTime(timeline, t);
      landed[cue] = f === 0 ? 0 : f;
    }
  }

  const hits: Simulation['hits'] = [];
  for (const contact of recording.contacts) {
    const frame = frameAtSimTime(timeline, contact.time);
    if (frame < -0.5 || frame > duration + 0.5) continue;
    const { time: _time, ...rest } = contact;
    hits.push({ ...rest, frame: frame === 0 ? 0 : frame });
  }

  return {
    duration,
    hits,
    landed,
    stretch: timeline.stretch,
    at(frame: number): BodyState[] {
      const simTime = simTimeAt(timeline, frame);
      const out: BodyState[] = new Array(recording.bodies.length);
      for (let i = 0; i < recording.bodies.length; i++) {
        const meta = recording.bodies[i];
        const pose = sampleBodyPose(recording, i, simTime);
        out[i] = meta.sprite
          ? { index: i, name: meta.name, ...pose, sprite: meta.sprite }
          : { index: i, name: meta.name, ...pose };
      }
      return out;
    },
    ropesAt(frame: number) {
      const simTime = simTimeAt(timeline, frame);
      const out: { width: number; sprite?: SpriteRef; points: Vec2[] }[] = [];
      for (const rope of recording.ropes) {
        if (rope.cutTime !== undefined && simTime >= rope.cutTime) continue;
        const points: Vec2[] = rope.nodes.map((node): Vec2 => {
          if (!('body' in node)) return node;
          const pose = sampleBodyPose(recording, node.body, simTime);
          const [s, c] = sincos(pose.angle);
          return [
            pose.x + node.at[0] * c - node.at[1] * s,
            pose.y + node.at[0] * s + node.at[1] * c,
          ];
        });
        out.push(
          rope.sprite
            ? { width: rope.width, sprite: rope.sprite, points }
            : { width: rope.width, points },
        );
      }
      return out;
    },
  };
}

/**
 * Searches rig starting variants and timeline alignment so every requested cue lands
 * within 0.5 frame of its target, returning a deterministic random-access simulation.
 */
export function solve(options: SolveOptions): Simulation {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const floor = options.floor ?? (height === 1080 ? 946 : Math.round(height * 0.875));
  const duration = options.duration;

  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`duration must be a positive finite number, got ${duration}`);
  }
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError(
      `width and height must be positive finite numbers, got ${width}x${height}`,
    );
  }
  const maxStretch = options.maxStretch ?? MAX_STRETCH;
  if (!Number.isFinite(maxStretch) || maxStretch < 1) {
    throw new RangeError(`maxStretch must be a finite number >= 1, got ${maxStretch}`);
  }
  const minStretch = 1 / maxStretch;
  const maxSimFrames = options.maxSimFrames;
  if (maxSimFrames !== undefined && (!Number.isFinite(maxSimFrames) || maxSimFrames <= 0)) {
    throw new RangeError(`maxSimFrames must be a positive finite number, got ${maxSimFrames}`);
  }

  const rigs = Array.isArray(options.rig) ? options.rig : [options.rig];
  const cueEntries: [string, number][] = Object.entries(options.cues)
    .map(([cue, frame]): [string, number] => [cue, frame === 0 ? 0 : frame])
    .sort((a, b) => a[1] - b[1]);

  for (const [cue, frame] of cueEntries) {
    if (!Number.isFinite(frame) || frame < 0 || frame > duration) {
      throw new RangeError(
        `Cue "${cue}" at frame ${frame} is outside duration (reachable range: 0..${duration})`,
      );
    }
  }

  const ctx: RigContext = { width, height, floor, duration, cues: options.cues };
  const combos = expandVariants(rigs, ctx);

  let bestRecording: RunRecording | undefined;
  let bestEval: ReturnType<typeof buildTimeline> | undefined;
  let bestTotalScore = Infinity;

  // Track reachable intervals across all variants so error messages report true bounds.
  const observedDeltaMin = new Map<string, number>();
  const observedDeltaMax = new Map<string, number>();

  for (const combo of combos) {
    const recording = runCandidate(rigs, combo, ctx, cueEntries, maxSimFrames);
    const evaluation = buildTimeline(cueEntries, recording.eventTimes, duration, maxStretch);
    const totalScore = evaluation.score + recording.penalty;

    for (let i = 1; i < cueEntries.length; i++) {
      const prevCue = cueEntries[i - 1][0];
      const currCue = cueEntries[i][0];
      const tPrev = recording.eventTimes[prevCue];
      const tCurr = recording.eventTimes[currCue];
      if (tPrev !== undefined && tCurr !== undefined && tCurr > tPrev) {
        const dt = tCurr - tPrev;
        observedDeltaMin.set(currCue, Math.min(observedDeltaMin.get(currCue) ?? Infinity, dt));
        observedDeltaMax.set(currCue, Math.max(observedDeltaMax.get(currCue) ?? 0, dt));
      }
    }

    const betterValidity =
      !bestEval || (evaluation.valid && !bestEval.valid) || evaluation.valid === bestEval.valid;
    if (betterValidity && ((evaluation.valid && !bestEval?.valid) || totalScore < bestTotalScore)) {
      bestRecording = recording;
      bestEval = evaluation;
      bestTotalScore = totalScore;
    }
    if (evaluation.valid && totalScore < EARLY_STOP_SCORE) break;
  }

  if (!bestRecording || !bestEval) {
    throw new Error('Solver could not evaluate any rig variants');
  }

  if (!bestEval.valid) {
    if (bestEval.missing.length > 0) {
      const cue = bestEval.missing[0];
      throw new Error(
        `Cue "${cue}" at frame ${options.cues[cue]} never occurred in simulation (reachable range: none)`,
      );
    }
    const fail = bestEval.failedCue!;
    const idx = cueEntries.findIndex(([name]) => name === fail.cue);
    const prevCue = idx > 0 ? cueEntries[idx - 1][0] : fail.prevCue;
    const prevFrame = idx > 0 ? cueEntries[idx - 1][1] : 0;
    const minDt = observedDeltaMin.get(fail.cue);
    const maxDt = observedDeltaMax.get(fail.cue);

    if (fail.reason === 'order' && minDt === undefined) {
      throw new Error(
        `Cue "${fail.cue}" occurs before "${prevCue}" in simulation and cannot land at frame ${fail.targetFrame} (after "${prevCue}" at frame ${prevFrame})`,
      );
    }

    const rawLo = minDt !== undefined ? Math.ceil(prevFrame + minDt * minStretch) : fail.minFrame;
    const rawHi = maxDt !== undefined ? Math.floor(prevFrame + maxDt * maxStretch) : fail.maxFrame;
    if (rawLo > duration) {
      throw new Error(
        `Cue "${fail.cue}" at frame ${fail.targetFrame} cannot be met within duration 0..${duration} (earliest reachable frame: ${rawLo})`,
      );
    }
    const lo = Math.max(0, Math.min(rawLo, duration));
    const hi = Math.max(lo, Math.min(duration, rawHi));
    throw new Error(
      `Cue "${fail.cue}" at frame ${fail.targetFrame} cannot be met within stretch limits (reachable range: ${lo}..${hi})`,
    );
  }

  for (const [cue, target] of cueEntries) {
    const t = bestRecording.eventTimes[cue];
    if (t === undefined) continue;
    const actual = frameAtSimTime(bestEval.timeline, t);
    if (Math.abs(actual - target) > 0.5) {
      throw new Error(
        `Cue "${cue}" landed on frame ${actual.toFixed(2)}, exceeding 0.5 frame tolerance from ${target} (reachable range: ${Math.floor(actual)}..${Math.ceil(actual)})`,
      );
    }
  }

  return buildSimulation(bestRecording, bestEval.timeline, cueEntries, duration);
}
