import type { World } from './world';

export type Vec2 = readonly [number, number];

export interface Material {
  friction: number;
  bounce: number;
  density: number;
}

export type MaterialName =
  | 'metal'
  | 'plastic'
  | 'glass'
  | 'ice'
  | 'stone'
  | 'wood'
  | 'cardboard'
  | 'paper'
  | 'leather'
  | 'fabric'
  | 'food';

/** outline points are relative to the body's centre, in pixels, y down */
export interface BodyDef {
  name: string;
  outline?: Vec2[];
  radius?: number;
  x: number;
  y: number;
  /** initial angle in radians */
  angle?: number;
  vx?: number;
  vy?: number;
  /** angular velocity in radians per frame */
  spin?: number;
  fixed?: boolean;
  material?: MaterialName | Material;
  layer?: number;
  sprite?: SpriteRef;
  mass?: number;
  sleeping?: boolean;
  /** bodies sharing a positive group ignore collisions with each other */
  group?: number;
  gravityScale?: number;
  airDrag?: number;
  spinDrag?: number;
  /** collides only with fixed bodies */
  ghost?: boolean;
  friction?: number;
  bounce?: number;
  density?: number;
  /** Fraction of velocity lost per frame, 0 = none. */
  linearDamping?: number;
  angularDamping?: number;
}

export interface SpriteRef {
  id: string;
  width: number;
  height: number;
  /** shard: polygon inside the sprite, relative to sprite centre */
  clip?: Vec2[];
  offset?: Vec2;
  flip?: boolean;
}

export interface Contact {
  time: number;
  a: string;
  b: string;
  x: number;
  y: number;
  impulse: number;
  indexA?: number;
  indexB?: number;
  speed?: number;
}

export interface BodyState {
  index: number;
  name: string;
  x: number;
  y: number;
  angle: number;
  visible: boolean;
  sprite?: SpriteRef;
}

/** cue name -> output frame on which that event must happen */
export type Cues = Record<string, number>;

export interface RigContext {
  width: number;
  height: number;
  floor: number;
  duration: number;
  cues: Cues;
}

export interface SlowMo {
  frame: number;
  scale: number;
  duration: number;
}

export interface Stage {
  world: World;
  /** event name -> simulated time, undefined until it happens */
  events: Record<string, () => number | undefined>;
  /** 0 is perfect; extra goals such as "land on the mark" */
  penalties: (() => number)[];
  ropes: Rope[];
  slowMo?: SlowMo;
}

export interface Rope {
  sprite?: SpriteRef;
  width: number;
  nodes: (Vec2 | { body: number; at: Vec2 })[];
  cutAt?: () => number | undefined;
}

export interface Rig {
  name: string;
  build(stage: Stage, ctx: RigContext, variant: number): void;
  variants?(ctx: RigContext): number[];
}

export interface SolveOptions {
  rig: Rig | Rig[];
  cues: Cues;
  duration: number;
  width?: number;
  height?: number;
  floor?: number;
  maxStretch?: number;
  maxSimFrames?: number;
}

export interface Simulation {
  duration: number;
  at(frame: number): BodyState[];
  ropesAt(frame: number): { width: number; sprite?: SpriteRef; points: Vec2[] }[];
  /** contacts in output frames, for sound and camera shake */
  hits: (Omit<Contact, 'time'> & { frame: number })[];
  /** cue -> frame it really landed on */
  landed: Record<string, number>;
  /** how far simulated time is stretched, 1 = untouched */
  stretch: number;
}

export interface AlphaImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray | readonly number[];
}

export interface OutlineOptions {
  tolerance?: number;
  maxPoints?: number;
  alphaThreshold?: number;
}

export interface CircleOptions {
  tolerance?: number;
  alphaThreshold?: number;
}
