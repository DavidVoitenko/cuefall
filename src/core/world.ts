import { PI, TAU, hypot2, polygonMass, sincos } from './math';
import { rect } from './shapes';
import type { BodyDef, Contact, Material, MaterialName, SpriteRef, Vec2 } from './types';

export const GRAVITY = 2.1;
export const SUBSTEPS = 2;
const SOLVER_ITERS = 6;
const H = 1 / (SUBSTEPS * SOLVER_ITERS);
const SLOP = 0.5;
const SPECULATIVE_MARGIN = 2;
const MAX_DEPENETRATION = 10;

export const MATERIALS: Record<MaterialName, Material> = {
  metal: { friction: 0.45, bounce: 0.16, density: 4 },
  plastic: { friction: 0.4, bounce: 0.3, density: 1 },
  glass: { friction: 0.3, bounce: 0.12, density: 2.4 },
  ice: { friction: 0.06, bounce: 0.1, density: 1 },
  stone: { friction: 0.65, bounce: 0.06, density: 2.6 },
  wood: { friction: 0.55, bounce: 0.16, density: 0.8 },
  cardboard: { friction: 0.5, bounce: 0.1, density: 0.3 },
  paper: { friction: 0.55, bounce: 0.04, density: 0.5 },
  leather: { friction: 0.6, bounce: 0.12, density: 0.7 },
  fabric: { friction: 0.7, bounce: 0.04, density: 0.6 },
  food: { friction: 0.5, bounce: 0.08, density: 1 },
};

const DEFAULT_MATERIAL: Material = { friction: 0.5, bounce: 0.1, density: 1 };

interface SoftParams {
  biasRate: number;
  massScale: number;
  impulseScale: number;
}

function makeSoft(hz: number, damping: number): SoftParams {
  const omega = TAU * hz;
  const a1 = 2 * damping + H * omega;
  const a2 = H * omega * a1;
  const a3 = 1 / (1 + a2);
  return { biasRate: omega / a1, massScale: a2 * a3, impulseScale: a3 };
}

const SOFT_BODY = makeSoft(1.5, 10);
const SOFT_WALL = makeSoft(3, 10);
const SOFT_JOINT = makeSoft(3, 2);

export interface Body {
  index: number;
  name: string;
  x: number;
  y: number;
  sin: number;
  cos: number;
  angle: number;
  vx: number;
  vy: number;
  spin: number;
  invMass: number;
  invInertia: number;
  mass: number;
  area: number;
  localVerts: [number, number][];
  localNormals: [number, number][];
  radius: number;
  boundRadius: number;
  friction: number;
  bounce: number;
  fixed: boolean;
  sleeping: boolean;
  quietSteps: number;
  group: number;
  layer: number;
  ghost: boolean;
  gravityScale: number;
  linearDamping: number;
  angularDamping: number;
  alive: boolean;
  worldVerts: [number, number][];
  worldNormals: [number, number][];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  dx: number;
  dy: number;
  dAngle: number;
  centroidOffset: Vec2;
  sprite?: SpriteRef;
}

export type JointKind = 'pin' | 'rope' | 'rod' | 'pulley';

export interface Joint {
  kind: JointKind;
  a: Body;
  b: Body;
  anchorA: Vec2;
  anchorB: Vec2;
  length: number;
  alive: boolean;
  wheelA?: Vec2;
  wheelB?: Vec2;
  jx: number;
  jy: number;
  j: number;
}

interface ManifoldPoint {
  id: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  sep0: number;
  jn: number;
  jt: number;
  maxJn: number;
  massN: number;
  massT: number;
  vn0: number;
}

interface Manifold {
  a: Body;
  b: Body;
  nx: number;
  ny: number;
  points: ManifoldPoint[];
  friction: number;
  bounce: number;
  wasTouching: boolean;
  impulse: number;
}

type ContactCandidate = { nx: number; ny: number; points: ManifoldPoint[] } | null;

function resolveMaterial(mat: BodyDef['material']): Material {
  if (!mat) return DEFAULT_MATERIAL;
  return typeof mat === 'string' ? MATERIALS[mat] : mat;
}

function pairKey(a: Body, b: Body): number {
  return a.index < b.index ? a.index * 65536 + b.index : b.index * 65536 + a.index;
}

function isStaticOrSleeping(body: Body): boolean {
  return body.sleeping || (body.fixed && !body.vx && !body.vy && !body.spin);
}

function rotateLocal(body: Body, point: Vec2): [number, number] {
  return [point[0] * body.cos - point[1] * body.sin, point[0] * body.sin + point[1] * body.cos];
}

export function bodyToWorld(body: Body, localComPoint: Vec2): Vec2 {
  const [rx, ry] = rotateLocal(body, localComPoint);
  return [body.x + rx, body.y + ry];
}

/** Body origin (where outline and sprite are centred) in world space. */
export function bodyOrigin(body: Body): Vec2 {
  const [ox, oy] = body.centroidOffset;
  return [body.x - ox * body.cos + oy * body.sin, body.y - ox * body.sin - oy * body.cos];
}

function updateBounds(body: Body): void {
  if (body.radius > 0) {
    body.minX = body.x - body.radius;
    body.maxX = body.x + body.radius;
    body.minY = body.y - body.radius;
    body.maxY = body.y + body.radius;
    return;
  }
  let minX = 1e9;
  let minY = 1e9;
  let maxX = -1e9;
  let maxY = -1e9;
  for (let i = 0; i < body.localVerts.length; i++) {
    const p = body.localVerts[i];
    const n = body.localNormals[i];
    const w = body.worldVerts[i];
    const m = body.worldNormals[i];
    w[0] = body.x + p[0] * body.cos - p[1] * body.sin;
    w[1] = body.y + p[0] * body.sin + p[1] * body.cos;
    m[0] = n[0] * body.cos - n[1] * body.sin;
    m[1] = n[0] * body.sin + n[1] * body.cos;
    if (w[0] < minX) minX = w[0];
    if (w[0] > maxX) maxX = w[0];
    if (w[1] < minY) minY = w[1];
    if (w[1] > maxY) maxY = w[1];
  }
  body.minX = minX;
  body.maxX = maxX;
  body.minY = minY;
  body.maxY = maxY;
}

function integrateBody(body: Body): void {
  const dx = body.vx * H;
  const dy = body.vy * H;
  const u = body.spin * H;
  body.x += dx;
  body.y += dy;
  body.dx += dx;
  body.dy += dy;
  body.dAngle += u;
  body.angle += u;
  // Small-angle rotation update keeps trig out of the inner substep loop.
  const s = body.sin + u * body.cos;
  const c = body.cos - u * body.sin;
  const inv = 1 / Math.sqrt(s * s + c * c);
  body.sin = s * inv;
  body.cos = c * inv;
}

function makePoint(id: number, a: Body, b: Body, x: number, y: number, sep: number): ManifoldPoint {
  return {
    id,
    ax: x - a.x,
    ay: y - a.y,
    bx: x - b.x,
    by: y - b.y,
    sep0: sep,
    jn: 0,
    jt: 0,
    maxJn: 0,
    massN: 0,
    massT: 0,
    vn0: 0,
  };
}

function flipCandidate(m: ContactCandidate): ContactCandidate {
  if (!m) return null;
  return {
    nx: -m.nx,
    ny: -m.ny,
    points: m.points.map((pt) => ({
      ...pt,
      ax: pt.bx,
      ay: pt.by,
      bx: pt.ax,
      by: pt.ay,
    })),
  };
}

function collideCircles(a: Body, b: Body): ContactCandidate {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = hypot2(dx, dy);
  const sep = d - a.radius - b.radius;
  if (sep > SPECULATIVE_MARGIN) return null;
  const nx = d > 1e-9 ? dx / d : 0;
  const ny = d > 1e-9 ? dy / d : 1;
  const x = a.x + nx * (a.radius + sep / 2);
  const y = a.y + ny * (a.radius + sep / 2);
  return { nx, ny, points: [makePoint(0, a, b, x, y, sep)] };
}

function collidePolyCircle(poly: Body, circle: Body): ContactCandidate {
  let bestEdge = 0;
  let bestSep = -1e9;
  const count = poly.worldVerts.length;
  for (let i = 0; i < count; i++) {
    const n = poly.worldNormals[i];
    const v = poly.worldVerts[i];
    const sep = n[0] * (circle.x - v[0]) + n[1] * (circle.y - v[1]);
    if (sep > bestSep) {
      bestSep = sep;
      bestEdge = i;
    }
  }
  if (bestSep > circle.radius + SPECULATIVE_MARGIN) return null;

  const p = poly.worldVerts[bestEdge];
  const q = poly.worldVerts[(bestEdge + 1) % count];
  const ex = q[0] - p[0];
  const ey = q[1] - p[1];
  const u = ((circle.x - p[0]) * ex + (circle.y - p[1]) * ey) / (ex * ex + ey * ey || 1);
  let nx = poly.worldNormals[bestEdge][0];
  let ny = poly.worldNormals[bestEdge][1];
  let sep = bestSep - circle.radius;

  if (bestSep > 0.01 && (u < 0 || u > 1)) {
    const corner = u < 0 ? p : q;
    const dx = circle.x - corner[0];
    const dy = circle.y - corner[1];
    const d = hypot2(dx, dy);
    sep = d - circle.radius;
    if (sep > SPECULATIVE_MARGIN) return null;
    nx = d > 1e-9 ? dx / d : 0;
    ny = d > 1e-9 ? dy / d : 1;
  }
  const x = circle.x - nx * (circle.radius + sep / 2);
  const y = circle.y - ny * (circle.radius + sep / 2);
  return { nx, ny, points: [makePoint(0, poly, circle, x, y, sep)] };
}

function findSeparatingAxis(a: Body, b: Body): [number, number] {
  let maxSep = -1e9;
  let edgeIndex = 0;
  for (let i = 0; i < a.worldVerts.length; i++) {
    const n = a.worldNormals[i];
    const p = a.worldVerts[i];
    let minProj = 1e9;
    for (const q of b.worldVerts) {
      const proj = n[0] * (q[0] - p[0]) + n[1] * (q[1] - p[1]);
      if (proj < minProj) minProj = proj;
    }
    if (minProj > maxSep) {
      maxSep = minProj;
      edgeIndex = i;
    }
  }
  return [maxSep, edgeIndex];
}

function collidePolygons(a: Body, b: Body): ContactCandidate {
  const [sepA, edgeA] = findSeparatingAxis(a, b);
  if (sepA > SPECULATIVE_MARGIN) return null;
  const [sepB, edgeB] = findSeparatingAxis(b, a);
  if (sepB > SPECULATIVE_MARGIN) return null;

  const flip = sepB > sepA + 0.1 * SLOP;
  const ref = flip ? b : a;
  const inc = flip ? a : b;
  const refIndex = flip ? edgeB : edgeA;
  const n = ref.worldNormals[refIndex];
  const p1 = ref.worldVerts[refIndex];
  const p2 = ref.worldVerts[(refIndex + 1) % ref.worldVerts.length];

  let incIndex = 0;
  let minDot = 1e9;
  for (let k = 0; k < inc.worldNormals.length; k++) {
    const dot = inc.worldNormals[k][0] * n[0] + inc.worldNormals[k][1] * n[1];
    if (dot < minDot) {
      minDot = dot;
      incIndex = k;
    }
  }
  const v1 = inc.worldVerts[incIndex];
  const v2 = inc.worldVerts[(incIndex + 1) % inc.worldVerts.length];

  const tx = -n[1];
  const ty = n[0];
  const l1 = p1[0] * tx + p1[1] * ty;
  const l2 = p2[0] * tx + p2[1] * ty;
  const lo = Math.min(l1, l2);
  const hi = Math.max(l1, l2);
  const u1 = v1[0] * tx + v1[1] * ty;
  const u2 = v2[0] * tx + v2[1] * ty;
  if (Math.max(Math.min(u1, u2), lo) > Math.min(Math.max(u1, u2), hi) + 1e-6) {
    return null;
  }

  const points: ManifoldPoint[] = [];
  const addClipped = (u: number, slot: number) => {
    const frac = u2 === u1 ? 0 : (u - u1) / (u2 - u1);
    const x = v1[0] + (v2[0] - v1[0]) * frac;
    const y = v1[1] + (v2[1] - v1[1]) * frac;
    const sep = n[0] * (x - p1[0]) + n[1] * (y - p1[1]);
    if (sep <= SPECULATIVE_MARGIN) {
      const id = (flip ? 1e6 : 0) + refIndex * 1000 + incIndex * 10 + slot;
      points.push(makePoint(id, a, b, x - (n[0] * sep) / 2, y - (n[1] * sep) / 2, sep));
    }
  };
  const c1 = Math.max(lo, Math.min(hi, u1));
  const c2 = Math.max(lo, Math.min(hi, u2));
  addClipped(c1, 0);
  if (Math.abs(c2 - c1) > 0.01) addClipped(c2, 1);
  return points.length > 0 ? { nx: flip ? -n[0] : n[0], ny: flip ? -n[1] : n[1], points } : null;
}

function detectCollision(a: Body, b: Body): ContactCandidate {
  if (a.radius > 0) {
    return b.radius > 0 ? collideCircles(a, b) : flipCandidate(collidePolyCircle(b, a));
  }
  return b.radius > 0 ? collidePolyCircle(a, b) : collidePolygons(a, b);
}

function normalVelocity(c: Manifold, pt: ManifoldPoint): number {
  const vx = c.b.vx - c.b.spin * pt.by - c.a.vx + c.a.spin * pt.ay;
  const vy = c.b.vy + c.b.spin * pt.bx - c.a.vy - c.a.spin * pt.ax;
  return vx * c.nx + vy * c.ny;
}

function applyImpulse(
  a: Body,
  b: Body,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  jx: number,
  jy: number,
): void {
  a.vx -= a.invMass * jx;
  a.vy -= a.invMass * jy;
  a.spin -= a.invInertia * (ax * jy - ay * jx);
  b.vx += b.invMass * jx;
  b.vy += b.invMass * jy;
  b.spin += b.invInertia * (bx * jy - by * jx);
}

function prepareManifold(c: Manifold): void {
  const { a, b, nx, ny } = c;
  for (const pt of c.points) {
    const ra = pt.ax * ny - pt.ay * nx;
    const rb = pt.bx * ny - pt.by * nx;
    const kn = a.invMass + b.invMass + a.invInertia * ra * ra + b.invInertia * rb * rb;
    const ta = -pt.ax * nx - pt.ay * ny;
    const tb = -pt.bx * nx - pt.by * ny;
    const kt = a.invMass + b.invMass + a.invInertia * ta * ta + b.invInertia * tb * tb;
    pt.massN = kn > 0 ? 1 / kn : 0;
    pt.massT = kt > 0 ? 1 / kt : 0;
    pt.vn0 = normalVelocity(c, pt);
    pt.maxJn = 0;
  }
}

function warmStartManifold(c: Manifold): void {
  for (const pt of c.points) {
    applyImpulse(
      c.a,
      c.b,
      pt.ax,
      pt.ay,
      pt.bx,
      pt.by,
      pt.jn * c.nx - pt.jt * c.ny,
      pt.jn * c.ny + pt.jt * c.nx,
    );
  }
}

function solveManifold(c: Manifold, withBias: boolean): void {
  const { a, b, nx, ny } = c;
  const soft = a.invMass > 0 && b.invMass > 0 ? SOFT_BODY : SOFT_WALL;
  // Solving 0 -> 1 -> 0 removes rotational bias when a flat box lands squarely on two points.
  const passes = c.points.length > 1 ? 3 : 1;
  for (let k = 0; k < passes; k++) {
    const pt = c.points[k % 2];
    const sep =
      pt.sep0 +
      (b.dx - b.dAngle * pt.by - a.dx + a.dAngle * pt.ay) * nx +
      (b.dy + b.dAngle * pt.bx - a.dy - a.dAngle * pt.ax) * ny;
    let bias = 0;
    let m = 1;
    let iScale = 0;
    if (sep > 0) {
      bias = sep / H;
    } else if (withBias) {
      bias = Math.max(soft.biasRate * Math.min(0, sep + SLOP), -MAX_DEPENETRATION);
      m = soft.massScale;
      iScale = soft.impulseScale;
    }
    const jn = Math.max(0, pt.jn - pt.massN * m * (normalVelocity(c, pt) + bias) - iScale * pt.jn);
    const delta = jn - pt.jn;
    pt.jn = jn;
    if (jn > pt.maxJn) pt.maxJn = jn;
    applyImpulse(a, b, pt.ax, pt.ay, pt.bx, pt.by, delta * nx, delta * ny);
  }
  for (const pt of c.points) {
    const vt =
      (b.vx - b.spin * pt.by - a.vx + a.spin * pt.ay) * -ny +
      (b.vy + b.spin * pt.bx - a.vy - a.spin * pt.ax) * nx;
    const limit = c.friction * pt.jn;
    const jt = Math.max(-limit, Math.min(limit, pt.jt - pt.massT * vt));
    const delta = jt - pt.jt;
    pt.jt = jt;
    applyImpulse(a, b, pt.ax, pt.ay, pt.bx, pt.by, -delta * ny, delta * nx);
  }
}

function applyBounce(c: Manifold): void {
  if (c.bounce <= 0) return;
  const passes = c.points.length > 1 ? 3 : 1;
  for (let k = 0; k < passes; k++) {
    const pt = c.points[k % 2];
    if (pt.vn0 < -3 && pt.maxJn > 0) {
      const jn = Math.max(0, pt.jn - pt.massN * (normalVelocity(c, pt) + c.bounce * pt.vn0));
      const delta = jn - pt.jn;
      pt.jn = jn;
      applyImpulse(c.a, c.b, pt.ax, pt.ay, pt.bx, pt.by, delta * c.nx, delta * c.ny);
    }
  }
}

function jointAxes(
  joint: Joint,
  armA: [number, number],
  armB: [number, number],
): { error: number; terms: [Body, [number, number], [number, number], number][] } {
  const px = joint.a.x + armA[0];
  const py = joint.a.y + armA[1];
  const qx = joint.b.x + armB[0];
  const qy = joint.b.y + armB[1];
  if (joint.kind === 'pulley' && joint.wheelA && joint.wheelB) {
    const ux = px - joint.wheelA[0];
    const uy = py - joint.wheelA[1];
    const vx = qx - joint.wheelB[0];
    const vy = qy - joint.wheelB[1];
    const da = hypot2(ux, uy) || 1;
    const db = hypot2(vx, vy) || 1;
    return {
      error: da + db - joint.length,
      terms: [
        [joint.a, armA, [ux / da, uy / da], -1],
        [joint.b, armB, [vx / db, vy / db], -1],
      ],
    };
  }
  const dx = qx - px;
  const dy = qy - py;
  const d = hypot2(dx, dy) || 1;
  return {
    error: d - joint.length,
    terms: [
      [joint.a, armA, [-dx / d, -dy / d], -1],
      [joint.b, armB, [dx / d, dy / d], -1],
    ],
  };
}

function warmStartJoint(joint: Joint): void {
  const armA = rotateLocal(joint.a, joint.anchorA);
  const armB = rotateLocal(joint.b, joint.anchorB);
  if (joint.kind === 'pin') {
    applyImpulse(joint.a, joint.b, armA[0], armA[1], armB[0], armB[1], joint.jx, joint.jy);
    return;
  }
  const { terms } = jointAxes(joint, armA, armB);
  for (const [body, arm, axis, sign] of terms) {
    const f = joint.j * sign;
    body.vx += body.invMass * axis[0] * f;
    body.vy += body.invMass * axis[1] * f;
    body.spin += body.invInertia * (arm[0] * axis[1] - arm[1] * axis[0]) * f;
  }
}

function solveJoint(joint: Joint, withBias: boolean): void {
  const armA = rotateLocal(joint.a, joint.anchorA);
  const armB = rotateLocal(joint.b, joint.anchorB);
  const { a, b } = joint;
  if (joint.kind === 'pin') {
    const k11 =
      a.invMass + b.invMass + a.invInertia * armA[1] * armA[1] + b.invInertia * armB[1] * armB[1];
    const k12 = -a.invInertia * armA[0] * armA[1] - b.invInertia * armB[0] * armB[1];
    const k22 =
      a.invMass + b.invMass + a.invInertia * armA[0] * armA[0] + b.invInertia * armB[0] * armB[0];
    const det = k11 * k22 - k12 * k12;
    if (Math.abs(det) < 1e-12) return;
    const ex = withBias ? SOFT_JOINT.biasRate * (b.x + armB[0] - a.x - armA[0]) : 0;
    const ey = withBias ? SOFT_JOINT.biasRate * (b.y + armB[1] - a.y - armA[1]) : 0;
    const m = withBias ? SOFT_JOINT.massScale : 1;
    const iScale = withBias ? SOFT_JOINT.impulseScale : 0;
    const vx = b.vx - b.spin * armB[1] - a.vx + a.spin * armA[1] + ex;
    const vy = b.vy + b.spin * armB[0] - a.vy - a.spin * armA[0] + ey;
    const jx = (-m * (k22 * vx - k12 * vy)) / det - iScale * joint.jx;
    const jy = (-m * (k11 * vy - k12 * vx)) / det - iScale * joint.jy;
    joint.jx += jx;
    joint.jy += jy;
    applyImpulse(a, b, armA[0], armA[1], armB[0], armB[1], jx, jy);
    return;
  }

  const { error, terms } = jointAxes(joint, armA, armB);
  let k = 0;
  let vel = 0;
  for (const [body, arm, axis] of terms) {
    const r = arm[0] * axis[1] - arm[1] * axis[0];
    k += body.invMass + body.invInertia * r * r;
    vel += (body.vx - body.spin * arm[1]) * axis[0] + (body.vy + body.spin * arm[0]) * axis[1];
  }
  if (k <= 0) return;

  let bias = 0;
  let m = 1;
  let iScale = 0;
  if (error < 0 && joint.kind !== 'rod') {
    bias = error / H;
  } else if (withBias) {
    bias = SOFT_JOINT.biasRate * error;
    m = SOFT_JOINT.massScale;
    iScale = SOFT_JOINT.impulseScale;
  }
  let nextJ = joint.j + (m * (vel + bias)) / k - iScale * joint.j;
  if (joint.kind !== 'rod') nextJ = Math.max(0, nextJ);
  const delta = nextJ - joint.j;
  joint.j = nextJ;
  for (const [body, arm, axis, sign] of terms) {
    const f = delta * sign;
    body.vx += body.invMass * axis[0] * f;
    body.vy += body.invMass * axis[1] * f;
    body.spin += body.invInertia * (arm[0] * axis[1] - arm[1] * axis[0]) * f;
  }
}

export class World {
  bodies: Body[] = [];
  joints: Joint[] = [];
  contacts: Contact[] = [];
  time = 0;
  stepCount = 0;
  gravity: number;
  contactThreshold: number;
  private manifolds = new Map<number, Manifold>();
  private hooks: ((world: World, time: number) => void)[] = [];

  constructor(options: { gravity?: number; contactThreshold?: number } = {}) {
    this.gravity = options.gravity ?? GRAVITY;
    this.contactThreshold = options.contactThreshold ?? 2.5;
  }

  add(def: BodyDef): Body {
    const mat = resolveMaterial(def.material);
    let radius = def.radius ?? 0;
    let rawOutline: readonly Vec2[] = def.outline ?? [];
    if (radius <= 0 && rawOutline.length === 0) {
      rawOutline = def.sprite ? rect(def.sprite.width, def.sprite.height) : rect(40, 40);
    }

    let verts: [number, number][] = [];
    let area = PI * radius * radius;
    let inertia = (area * radius * radius) / 2;
    let centroidOffset: Vec2 = [0, 0];

    if (radius <= 0 && rawOutline.length > 0) {
      radius = 0;
      const m = polygonMass(rawOutline);
      area = Math.max(1e-3, m.area);
      inertia = Math.max(1e-3, m.inertia);
      centroidOffset = m.centroid;
      verts = rawOutline.map(([x, y]): [number, number] => [
        x - centroidOffset[0],
        y - centroidOffset[1],
      ]);
      const signed = verts.reduce((acc, p, i) => {
        const q = verts[(i + 1) % verts.length];
        return acc + p[0] * q[1] - q[0] * p[1];
      }, 0);
      if (signed < 0) verts.reverse();
    }

    const normals: [number, number][] = verts.map((p, i) => {
      const q = verts[(i + 1) % verts.length];
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const d = hypot2(dx, dy) || 1;
      return [dy / d, -dx / d];
    });

    const mass = def.mass ?? Math.max(1e-4, (area * mat.density) / 1e4);
    const angle = def.angle ?? 0;
    const [sin, cos] = sincos(angle);
    const fixed = Boolean(def.fixed);
    const boundRadius =
      radius > 0 ? radius : verts.reduce((best, p) => Math.max(best, hypot2(p[0], p[1])), 0);

    const body: Body = {
      index: this.bodies.length,
      name: def.name,
      x: def.x + centroidOffset[0] * cos - centroidOffset[1] * sin,
      y: def.y + centroidOffset[0] * sin + centroidOffset[1] * cos,
      sin,
      cos,
      angle,
      vx: def.vx ?? 0,
      vy: def.vy ?? 0,
      spin: def.spin ?? 0,
      invMass: fixed ? 0 : 1 / mass,
      invInertia: fixed ? 0 : area / (mass * inertia),
      mass,
      area,
      localVerts: verts,
      localNormals: normals,
      radius,
      boundRadius,
      friction: mat.friction,
      bounce: mat.bounce,
      fixed,
      sleeping: Boolean(def.sleeping),
      quietSteps: 0,
      group: def.group ?? 0,
      layer: def.layer ?? 0,
      ghost: Boolean(def.ghost),
      gravityScale: def.gravityScale ?? 1,
      linearDamping: def.linearDamping ?? 0,
      angularDamping: def.angularDamping ?? 0,
      alive: true,
      worldVerts: verts.map((): [number, number] => [0, 0]),
      worldNormals: normals.map((): [number, number] => [0, 0]),
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
      dx: 0,
      dy: 0,
      dAngle: 0,
      centroidOffset,
      sprite: def.sprite,
    };
    this.bodies.push(body);
    updateBounds(body);
    return body;
  }

  private toComAnchor(body: Body, point: Vec2): Vec2 {
    return [point[0] - body.centroidOffset[0], point[1] - body.centroidOffset[1]];
  }

  private addJoint(
    kind: JointKind,
    a: Body,
    anchorA: Vec2,
    b: Body,
    anchorB: Vec2,
    extra: { length?: number; wheelA?: Vec2; wheelB?: Vec2 } = {},
  ): Joint {
    const localA = this.toComAnchor(a, anchorA);
    const localB = this.toComAnchor(b, anchorB);
    let length = extra.length;
    if (length === undefined) {
      const p = bodyToWorld(a, localA);
      const q = bodyToWorld(b, localB);
      if (kind === 'pulley' && extra.wheelA && extra.wheelB) {
        length =
          hypot2(p[0] - extra.wheelA[0], p[1] - extra.wheelA[1]) +
          hypot2(q[0] - extra.wheelB[0], q[1] - extra.wheelB[1]);
      } else {
        length = hypot2(p[0] - q[0], p[1] - q[1]);
      }
    }
    const joint: Joint = {
      kind,
      a,
      b,
      anchorA: localA,
      anchorB: localB,
      length,
      alive: true,
      wheelA: extra.wheelA,
      wheelB: extra.wheelB,
      jx: 0,
      jy: 0,
      j: 0,
    };
    this.joints.push(joint);
    return joint;
  }

  pin(a: Body, anchorA: Vec2, b: Body, anchorB: Vec2): Joint {
    return this.addJoint('pin', a, anchorA, b, anchorB);
  }

  rope(a: Body, anchorA: Vec2, b: Body, anchorB: Vec2, length?: number): Joint {
    return this.addJoint('rope', a, anchorA, b, anchorB, { length });
  }

  rod(a: Body, anchorA: Vec2, b: Body, anchorB: Vec2, length?: number): Joint {
    return this.addJoint('rod', a, anchorA, b, anchorB, { length });
  }

  pulley(
    a: Body,
    anchorA: Vec2,
    b: Body,
    anchorB: Vec2,
    wheelA: Vec2,
    wheelB: Vec2,
    length?: number,
  ): Joint {
    return this.addJoint('pulley', a, anchorA, b, anchorB, { wheelA, wheelB, length });
  }

  beforeStep(hook: (world: World, time: number) => void): void {
    this.hooks.push(hook);
  }

  wake(body?: Body): void {
    const list = body ? [body] : this.bodies;
    for (const item of list) {
      if (item.sleeping) {
        item.sleeping = false;
        item.quietSteps = 0;
      }
    }
  }

  remove(body: Body): void {
    body.alive = false;
    for (const [key, manifold] of this.manifolds) {
      if (manifold.a === body || manifold.b === body) {
        this.wake(manifold.a);
        this.wake(manifold.b);
        this.manifolds.delete(key);
      }
    }
    for (const joint of this.joints) {
      if (joint.a === body || joint.b === body) joint.alive = false;
    }
  }

  firstContact(nameA: string, nameB: string, afterTime = 0): () => number | undefined {
    return () =>
      this.contacts.find(
        (c) =>
          c.time >= afterTime &&
          ((c.a === nameA && c.b === nameB) || (c.a === nameB && c.b === nameA)),
      )?.time;
  }

  /** Advances simulation by one full output frame (SUBSTEPS collision passes). */
  step(): void {
    for (let i = 0; i < SUBSTEPS; i++) this.stepSubstep();
  }

  /** Advances simulation by one collision substep (1 / SUBSTEPS frame). */
  stepSubstep(): void {
    for (const hook of this.hooks) hook(this, this.time);
    this.detectPairs();

    const activeContacts: Manifold[] = [];
    for (const c of this.manifolds.values()) {
      if (c.points.length > 0 && !(isStaticOrSleeping(c.a) && isStaticOrSleeping(c.b))) {
        prepareManifold(c);
        activeContacts.push(c);
      }
    }
    const activeJoints = this.joints.filter(
      (j) => j.alive && !(isStaticOrSleeping(j.a) && isStaticOrSleeping(j.b)),
    );
    const dynamic = this.bodies.filter((b) => b.alive && !b.sleeping && !b.fixed);
    const kinematic = this.bodies.filter((b) => b.alive && b.fixed && (b.vx || b.vy || b.spin));
    for (const b of this.bodies) {
      b.dx = 0;
      b.dy = 0;
      b.dAngle = 0;
    }

    for (let iter = 0; iter < SOLVER_ITERS; iter++) {
      for (const b of dynamic) {
        b.vy += this.gravity * b.gravityScale * H;
        const linDamp = 1 / (1 + H * b.linearDamping);
        b.vx *= linDamp;
        b.vy *= linDamp;
        b.spin *= 1 / (1 + H * b.angularDamping);
      }
      for (const c of activeContacts) warmStartManifold(c);
      for (const j of activeJoints) warmStartJoint(j);
      for (const j of activeJoints) solveJoint(j, true);
      for (const c of activeContacts) solveManifold(c, true);
      for (const b of dynamic) integrateBody(b);
      for (const b of kinematic) integrateBody(b);
      for (const j of activeJoints) solveJoint(j, false);
      for (const c of activeContacts) solveManifold(c, false);
    }

    for (const c of activeContacts) applyBounce(c);
    this.time += 1 / SUBSTEPS;
    this.stepCount++;
    for (const b of dynamic) updateBounds(b);
    for (const b of kinematic) updateBounds(b);
    this.recordContacts(activeContacts);
    this.updateSleep(dynamic);
  }

  private detectPairs(): void {
    const alive = this.bodies
      .filter((b) => b.alive)
      .sort((a, b) => a.minX - b.minX || a.index - b.index);
    const seen = new Set<number>();
    const linked = new Set<number>();
    for (const j of this.joints) {
      if (j.alive) linked.add(pairKey(j.a, j.b));
    }

    for (let i = 0; i < alive.length; i++) {
      const a = alive[i];
      for (let j = i + 1; j < alive.length && alive[j].minX <= a.maxX + SPECULATIVE_MARGIN; j++) {
        const b = alive[j];
        if (
          b.minY > a.maxY + SPECULATIVE_MARGIN ||
          a.minY > b.maxY + SPECULATIVE_MARGIN ||
          (!a.invMass && !b.invMass) ||
          (a.group > 0 && a.group === b.group) ||
          (a.layer !== 0 && b.layer !== 0 && a.layer !== b.layer) ||
          (a.ghost && b.invMass > 0) ||
          (b.ghost && a.invMass > 0)
        ) {
          continue;
        }
        const key = pairKey(a, b);
        if (linked.has(key)) continue;
        if (isStaticOrSleeping(a) && isStaticOrSleeping(b)) {
          if (this.manifolds.has(key)) seen.add(key);
          continue;
        }
        const [p, q] = a.index < b.index ? [a, b] : [b, a];
        const hit = detectCollision(p, q);
        if (!hit) continue;
        seen.add(key);
        let manifold = this.manifolds.get(key);
        if (!manifold) {
          manifold = {
            a: p,
            b: q,
            nx: 0,
            ny: 0,
            points: [],
            friction: Math.sqrt(p.friction * q.friction),
            bounce: Math.max(p.bounce, q.bounce),
            wasTouching: false,
            impulse: 0,
          };
          this.manifolds.set(key, manifold);
        }
        const prev = manifold.points;
        manifold.nx = hit.nx;
        manifold.ny = hit.ny;
        manifold.points = hit.points.map((pt) => {
          const match = prev.find((old) => old.id === pt.id);
          if (match) {
            pt.jn = match.jn;
            pt.jt = match.jt;
          }
          return pt;
        });
      }
    }

    for (const [key, manifold] of this.manifolds) {
      if (!seen.has(key)) {
        if (manifold.wasTouching) {
          if (!manifold.a.alive || !manifold.a.sleeping) this.wake(manifold.b);
          if (!manifold.b.alive || !manifold.b.sleeping) this.wake(manifold.a);
        }
        this.manifolds.delete(key);
      }
    }
  }

  private recordContacts(active: Manifold[]): void {
    for (const c of active) {
      let impulse = 0;
      let speed = 0;
      let sx = 0;
      let sy = 0;
      let count = 0;
      for (const pt of c.points) {
        if (pt.maxJn > 0) {
          impulse += pt.maxJn;
          speed = Math.max(speed, -pt.vn0);
          sx += c.a.x + pt.ax;
          sy += c.a.y + pt.ay;
          count++;
        }
      }
      if (count > 0) {
        if (c.a.sleeping) this.wake(c.a);
        if (c.b.sleeping) this.wake(c.b);
      }
      if (
        count > 0 &&
        speed > this.contactThreshold &&
        (!c.wasTouching || speed > 3 * this.contactThreshold)
      ) {
        this.contacts.push({
          time: this.time,
          a: c.a.name,
          b: c.b.name,
          x: sx / count,
          y: sy / count,
          impulse,
          indexA: c.a.index,
          indexB: c.b.index,
          speed,
        });
      }
      c.wasTouching = count > 0;
      c.impulse = impulse;
    }
  }

  private updateSleep(dynamic: Body[]): void {
    for (const b of dynamic) {
      const calm =
        Math.abs(b.vx) + Math.abs(b.vy) < 0.35 && Math.abs(b.spin) * b.boundRadius < 0.35;
      b.quietSteps = calm ? b.quietSteps + 1 : 0;
    }
    const noisy = new Set<Body>();
    const supported = new Set<Body>();
    for (const c of this.manifolds.values()) {
      if (!c.wasTouching) continue;
      if (c.a.quietSteps < 8 && !isStaticOrSleeping(c.a)) noisy.add(c.b);
      if (c.b.quietSteps < 8 && !isStaticOrSleeping(c.b)) noisy.add(c.a);
      supported.add(c.a);
      supported.add(c.b);
    }
    for (const j of this.joints) {
      if (j.alive) {
        noisy.add(j.a);
        noisy.add(j.b);
      }
    }
    for (const b of dynamic) {
      if (b.quietSteps > 16 && supported.has(b) && !noisy.has(b)) {
        b.sleeping = true;
        b.vx = 0;
        b.vy = 0;
        b.spin = 0;
      }
    }
  }
}
