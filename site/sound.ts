import type { SceneHit } from './scenes';

export interface SoundEngine {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): boolean;
  triggerForStep(hits: readonly SceneHit[], prevFrame: number, currFrame: number): void;
}

const METAL_PATTERN = /coin|ball|link|safe|heavy|bell|alarm|weight/i;
const WATER_PATTERN = /water|splash|wave|pour/i;
const CLOTH_PATTERN = /satin|cloth|yank/i;

function createNoiseBuffer(ctx: AudioContext, seconds = 0.22): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let state = 0x1234567;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = (state / 0xffffffff) * 2 - 1;
  }
  return buffer;
}

function playMetalHit(ctx: AudioContext, dest: AudioNode, strength: number, now: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  const base = 640 + strength * 420;
  osc.frequency.setValueAtTime(base, now);
  osc.frequency.exponentialRampToValueAtTime(base * 0.68, now + 0.14);
  gain.gain.setValueAtTime(strength * 0.26, now);
  gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.18);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(now);
  osc.stop(now + 0.19);
}

function playNoiseHit(
  ctx: AudioContext,
  noise: AudioBuffer,
  dest: AudioNode,
  freq: number,
  q: number,
  dur: number,
  gainPeak: number,
  now: number,
): void {
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(freq, now);
  filter.Q.setValueAtTime(q, now);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(gainPeak, now);
  gain.gain.exponentialRampToValueAtTime(0.0008, now + dur);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  src.start(now);
  src.stop(now + dur + 0.01);
}

function playThud(ctx: AudioContext, dest: AudioNode, strength: number, now: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(135 + strength * 35, now);
  osc.frequency.exponentialRampToValueAtTime(42, now + 0.13);
  gain.gain.setValueAtTime(strength * 0.42, now);
  gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.15);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(now);
  osc.stop(now + 0.16);
}

export function createSoundEngine(): SoundEngine {
  let enabled = false;
  let audioCtx: AudioContext | null = null;
  let master: GainNode | null = null;
  let noise: AudioBuffer | null = null;
  let lastTriggerAt = 0;

  function ensureContext(): AudioContext | null {
    if (!audioCtx && typeof AudioContext !== 'undefined') {
      audioCtx = new AudioContext();
      master = audioCtx.createGain();
      master.gain.value = 0.42;
      master.connect(audioCtx.destination);
      noise = createNoiseBuffer(audioCtx);
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }
    return audioCtx;
  }

  function synthesize(hit: SceneHit): void {
    const ctx = ensureContext();
    if (!ctx || !master || !noise) return;
    const now = ctx.currentTime;
    const strength = Math.min(0.95, Math.max(0.14, hit.impulse / 42));
    const names = `${hit.a} ${hit.b}`;

    if (WATER_PATTERN.test(names)) {
      playNoiseHit(ctx, noise, master, 780, 1.4, 0.2, strength * 0.3, now);
      playThud(ctx, master, strength * 0.45, now);
    } else if (CLOTH_PATTERN.test(names)) {
      playNoiseHit(ctx, noise, master, 1450, 0.9, 0.16, strength * 0.28, now);
    } else if (METAL_PATTERN.test(names)) {
      playMetalHit(ctx, master, strength, now);
      playThud(ctx, master, strength * 0.55, now);
    } else {
      playThud(ctx, master, strength, now);
      playNoiseHit(ctx, noise, master, 420, 1.1, 0.09, strength * 0.24, now);
    }
  }

  return {
    isEnabled: () => enabled,
    setEnabled(next) {
      enabled = next;
      if (enabled) ensureContext();
      return enabled;
    },
    triggerForStep(hits, prevFrame, currFrame) {
      if (!enabled || hits.length === 0) return;
      const nowMs = Date.now();
      if (nowMs - lastTriggerAt < 28) return;

      const crossed: SceneHit[] = [];
      const wrapped = currFrame < prevFrame;
      for (let i = 0; i < hits.length; i++) {
        const hit = hits[i];
        if (hit.impulse < 4) continue;
        const matched = wrapped
          ? hit.frame > prevFrame || hit.frame <= currFrame
          : hit.frame > prevFrame && hit.frame <= currFrame;
        if (matched) crossed.push(hit);
      }
      if (crossed.length === 0) return;

      crossed.sort((a, b) => b.impulse - a.impulse);
      const limit = Math.min(2, crossed.length);
      for (let i = 0; i < limit; i++) synthesize(crossed[i]);
      lastTriggerAt = nowMs;
    },
  };
}
