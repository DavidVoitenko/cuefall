import {
  clamp,
  createBufferSurface,
  hash01,
  normalize3,
  parseColor,
  rgba,
  type RGB,
  type Vec2,
  type Vec3,
} from './util';

export type { RGB, Vec2, Vec3 };

export interface ClothYank {
  /** Frame on which the pull force turns on. */
  readonly frame: number;
  /** Pull acceleration in px / frame^2 along x. */
  readonly x: number;
  /** Pull acceleration in px / frame^2 along y. */
  readonly y: number;
}

export interface ClothOptions {
  /** Convex polygon of the draped object in world pixels (y down). */
  readonly outline: readonly Vec2[];
  /** Total thickness of the draped object along z (occupies [-thickness/2, +thickness/2]). */
  readonly thickness: number;
  /** Floor y coordinate in pixels. */
  readonly floor: number;
  /** Cloth width in pixels (along x). */
  readonly width: number;
  /** Cloth depth in pixels (along z). */
  readonly depth: number;
  /** Frame when the cloth starts falling from above; omit or < 0 to start pre-draped. */
  readonly dropAt?: number;
  /** Edge pull event starting on yank.frame. */
  readonly yank?: ClothYank;
  /** Frame when the object beneath disappears so the cloth collapses. */
  readonly vanishAt?: number;
  /** Number of output frames to simulate (0 .. duration inclusive). */
  readonly duration: number;
  /** Grid columns (default 46). */
  readonly columns?: number;
  /** Grid rows (default 38). */
  readonly rows?: number;
}

export interface ClothSimulation {
  readonly columns: number;
  readonly rows: number;
  readonly duration: number;
  readonly thickness: number;
  readonly floor: number;
  /** Vertex positions [x, y, z, ...] for the requested frame (interpolates fractional frames). */
  at(frame: number): Float32Array;
}

export interface ClothDrawOptions {
  /** Base satin color as hex/rgb string or [r, g, b]. */
  readonly color: string | RGB;
  /** Direction vector toward the key light. */
  readonly light: Vec3;
  /** Optional light tint (default warm white). */
  readonly lightColor?: string | RGB;
  /** Optional floor shadow color (default dark neutral). */
  readonly shadowColor?: string | RGB;
  /** Render only back half (z < 0), front half (z >= 0), or full cloth (default 'all'). */
  readonly pass?: 'back' | 'front' | 'all';
  /** Offscreen rasterizer scale factor (default 0.8). */
  readonly scale?: number;
}

const DEFAULT_COLUMNS = 46;
const DEFAULT_ROWS = 38;
const SUBSTEPS = 3;
const ITERATIONS = 9;
const SETTLE_FRAMES = 90;
const GRAVITY = 1.9;
const COLLISION_MARGIN = 5;
const CAM_SIN = 0.26;
const CAM_COS = 0.965;

interface SpringSet {
  readonly pairs: Int32Array;
  readonly rest: Float64Array;
  readonly stiff: Float64Array;
  readonly count: number;
}

interface Collider {
  readonly poly: readonly Vec2[];
  readonly normals: readonly Vec2[];
  readonly cx: number;
  readonly topY: number;
  readonly halfDepth: number;
}

function buildCollider(outline: readonly Vec2[], thickness: number): Collider {
  const pts: Vec2[] = outline.map(([x, y]) => [x, y]);
  let signedArea = 0;
  let minX = 1e9;
  let maxX = -1e9;
  let topY = 1e9;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    signedArea += a[0] * b[1] - b[0] * a[1];
    if (a[0] < minX) minX = a[0];
    if (a[0] > maxX) maxX = a[0];
    if (a[1] < topY) topY = a[1];
  }
  // Clockwise winding in y-down screen space ensures [dy, -dx] points outward.
  if (signedArea < 0) pts.reverse();
  const normals: Vec2[] = pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    return [dy / len, -dx / len];
  });
  const cx = pts.length ? (minX + maxX) * 0.5 : 0;
  return {
    poly: pts,
    normals,
    cx,
    topY: pts.length ? topY : 0,
    halfDepth: Math.max(1, thickness * 0.5),
  };
}

function buildSprings(cols: number, rows: number, sx: number, sz: number): SpringSet {
  const maxSprings = cols * rows * 6;
  const pairs = new Int32Array(maxSprings * 2);
  const rest = new Float64Array(maxSprings);
  const stiff = new Float64Array(maxSprings);
  const diag = Math.sqrt(sx * sx + sz * sz);
  let count = 0;
  const add = (a: number, b: number, length: number, k: number) => {
    pairs[count * 2] = a;
    pairs[count * 2 + 1] = b;
    rest[count] = length;
    stiff[count] = k;
    count++;
  };
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const idx = j * cols + i;
      if (i + 1 < cols) add(idx, idx + 1, sx, 1);
      if (j + 1 < rows) add(idx, idx + cols, sz, 1);
      if (i + 1 < cols && j + 1 < rows) {
        add(idx, idx + cols + 1, diag, 0.5);
        add(idx + 1, idx + cols, diag, 0.5);
      }
      if (i + 2 < cols) add(idx, idx + 2, sx * 2, 0.16);
      if (j + 2 < rows) add(idx, idx + cols * 2, sz * 2, 0.16);
    }
  }
  return { pairs, rest, stiff, count };
}

function initClothGrid(
  cols: number,
  rows: number,
  width: number,
  depth: number,
  cx: number,
  topY: number,
  dropAt: number,
): {
  X: Float64Array;
  Y: Float64Array;
  Z: Float64Array;
  pX: Float64Array;
  pY: Float64Array;
  pZ: Float64Array;
} {
  const total = cols * rows;
  const X = new Float64Array(total);
  const Y = new Float64Array(total);
  const Z = new Float64Array(total);
  const pX = new Float64Array(total);
  const pY = new Float64Array(total);
  const pZ = new Float64Array(total);
  const sx = width / (cols - 1);
  const sz = depth / (rows - 1);
  const y0 = dropAt < 0 ? topY - 24 : topY - 620;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      let x = cx - width * 0.5 + i * sx;
      let y = y0 - (((i * 13 + j * 7) % 9) - 4) * 1.6;
      const z = -depth * 0.5 + j * sz;
      if (dropAt >= 0) {
        // Thrown posture: far edge higher, trailing corners, diagonal pre-folds.
        const u = (i / (cols - 1) - 0.5) * 2;
        const v = (j / (rows - 1) - 0.5) * 2;
        const s = u * 2.6 + v * 0.7;
        const b = s - Math.round(s);
        const c = v * 1.6 - u * 0.9;
        const e = c - Math.round(c);
        y =
          y0 + v * 150 - u * u * 130 + (1 - 16 * b * b * Math.abs(b)) * 26 + (1 - 12 * e * e) * 14;
        x = cx - width * 0.46 + i * sx * 0.92;
      }
      X[k] = pX[k] = x;
      Y[k] = pY[k] = y;
      Z[k] = pZ[k] = z;
    }
  }
  return { X, Y, Z, pX, pY, pZ };
}

function resolveVertexCollision(
  k: number,
  X: Float64Array,
  Y: Float64Array,
  Z: Float64Array,
  pX: Float64Array,
  pY: Float64Array,
  pZ: Float64Array,
  col: Collider,
  floor: number,
  vanished: boolean,
  yanking: boolean,
): void {
  const { poly, normals, halfDepth } = col;
  if (!vanished && poly.length >= 3 && Z[k] < halfDepth && Z[k] > -halfDepth) {
    let maxDist = -1e9;
    let best = 0;
    for (let i = 0; i < poly.length; i++) {
      const dist = normals[i][0] * (X[k] - poly[i][0]) + normals[i][1] * (Y[k] - poly[i][1]);
      if (dist > maxDist) {
        maxDist = dist;
        best = i;
      }
    }
    if (maxDist < COLLISION_MARGIN) {
      const pushZ = halfDepth - Math.abs(Z[k]);
      const pushXY = COLLISION_MARGIN - maxDist;
      if (pushZ < pushXY) {
        Z[k] += (Z[k] >= 0 ? 1 : -1) * pushZ;
      } else {
        X[k] += normals[best][0] * pushXY;
        Y[k] += normals[best][1] * pushXY;
      }
      if (!yanking) {
        pX[k] += (X[k] - pX[k]) * 0.55;
        pY[k] += (Y[k] - pY[k]) * 0.35;
        pZ[k] += (Z[k] - pZ[k]) * 0.55;
      } else {
        pX[k] += (X[k] - pX[k]) * 0.08;
      }
    }
  }
  if (Y[k] > floor) {
    Y[k] = floor;
    pX[k] += (X[k] - pX[k]) * 0.5;
    pZ[k] += (Z[k] - pZ[k]) * 0.5;
    // If floor clamping pushed back into an object extending below floor, escape along non-downward axis.
    if (!vanished && poly.length >= 3 && Z[k] < halfDepth && Z[k] > -halfDepth) {
      let inside = true;
      let bestEscape = halfDepth - Math.abs(Z[k]);
      let bestEdge = -1;
      for (let i = 0; i < poly.length; i++) {
        const dist = normals[i][0] * (X[k] - poly[i][0]) + normals[i][1] * (Y[k] - poly[i][1]);
        if (dist >= 0) {
          inside = false;
          break;
        }
        if (normals[i][1] <= 0.01 && -dist < bestEscape) {
          bestEscape = -dist;
          bestEdge = i;
        }
      }
      if (inside) {
        if (bestEdge >= 0) {
          X[k] += normals[bestEdge][0] * (bestEscape + 1);
          Y[k] = Math.min(floor, Y[k] + normals[bestEdge][1] * (bestEscape + 1));
        } else {
          Z[k] = Z[k] >= 0 ? halfDepth : -halfDepth;
        }
      }
    }
  }
}

export function simulateCloth(options: ClothOptions): ClothSimulation {
  const cols = Math.max(4, Math.round(options.columns ?? DEFAULT_COLUMNS));
  const rows = Math.max(4, Math.round(options.rows ?? DEFAULT_ROWS));
  const total = cols * rows;
  const duration = Math.max(1, Math.round(options.duration));
  const dropAt = options.dropAt ?? -1;
  const settle = dropAt < 0 ? SETTLE_FRAMES : 0;
  const col = buildCollider(options.outline, options.thickness);
  const sx = options.width / (cols - 1);
  const sz = options.depth / (rows - 1);
  const springs = buildSprings(cols, rows, sx, sz);
  const { X, Y, Z, pX, pY, pZ } = initClothGrid(
    cols,
    rows,
    options.width,
    options.depth,
    col.cx,
    col.topY,
    dropAt,
  );

  const pins: number[] = [];
  if (options.yank) {
    const edge = options.yank.x >= 0 ? cols - 1 : 0;
    const j0 = Math.floor(rows * 0.3);
    const j1 = Math.ceil(rows * 0.72);
    for (let j = j0; j < j1; j++) {
      for (let i = 0; i < Math.min(3, cols); i++) {
        pins.push(j * cols + (edge ? edge - i : i));
      }
    }
  }
  const pinX = new Float64Array(pins.length);
  const pinY = new Float64Array(pins.length);
  const pinZ = new Float64Array(pins.length);
  let rx = 0;
  let ry = 0;
  let vx = 0;
  let vy = 0;

  const h = 1 / SUBSTEPS;
  const gravityStep = GRAVITY * h * h;
  const frames: Float32Array[] = [];

  for (let f = -settle; f <= duration; f++) {
    if (f >= 0) {
      const snap = new Float32Array(total * 3);
      for (let k = 0; k < total; k++) {
        snap[k * 3] = X[k];
        snap[k * 3 + 1] = Y[k];
        snap[k * 3 + 2] = Z[k];
      }
      frames.push(snap);
    }
    if (f === duration) break;
    if (dropAt >= 0 && f < dropAt) continue;

    const vanished = options.vanishAt !== undefined && f >= options.vanishAt;
    const yanking = options.yank !== undefined && f >= options.yank.frame;
    if (yanking && f === options.yank!.frame) {
      for (let p = 0; p < pins.length; p++) {
        const k = pins[p];
        pinX[p] = X[k];
        pinY[p] = Y[k];
        pinZ[p] = Z[k];
      }
    }

    const dampY = dropAt >= 0 && f < dropAt + 26 ? 0.975 : 0.985;
    for (let sub = 0; sub < SUBSTEPS; sub++) {
      for (let k = 0; k < total; k++) {
        const dx = (X[k] - pX[k]) * 0.985;
        const dy = (Y[k] - pY[k]) * dampY;
        const dz = (Z[k] - pZ[k]) * 0.97;
        pX[k] = X[k];
        pY[k] = Y[k];
        pZ[k] = Z[k];
        X[k] += dx;
        Y[k] += dy + gravityStep;
        Z[k] += dz;
      }
      if (yanking) {
        vx += options.yank!.x * h;
        vy += options.yank!.y * h;
        rx += vx * h;
        ry += vy * h;
      }
      for (let it = 0; it < ITERATIONS; it++) {
        for (let m = 0; m < springs.count; m++) {
          const a = springs.pairs[m * 2];
          const b = springs.pairs[m * 2 + 1];
          const dx = X[b] - X[a];
          const dy = Y[b] - Y[a];
          const dz = Z[b] - Z[a];
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
          const corr = ((d - springs.rest[m]) / d) * 0.5 * springs.stiff[m];
          X[a] += dx * corr;
          Y[a] += dy * corr;
          Z[a] += dz * corr;
          X[b] -= dx * corr;
          Y[b] -= dy * corr;
          Z[b] -= dz * corr;
        }
        if (yanking) {
          for (let p = 0; p < pins.length; p++) {
            const k = pins[p];
            X[k] = pinX[p] + rx;
            Y[k] = pinY[p] + ry;
            Z[k] = pinZ[p];
          }
        }
        for (let k = 0; k < total; k++) {
          resolveVertexCollision(k, X, Y, Z, pX, pY, pZ, col, options.floor, vanished, yanking);
        }
      }
    }
  }

  return {
    columns: cols,
    rows,
    duration,
    thickness: options.thickness,
    floor: options.floor,
    at(frame: number): Float32Array {
      const u = clamp(frame, 0, frames.length - 1);
      const i = Math.min(Math.floor(u), frames.length - 1);
      const frac = u - i;
      const a = frames[i];
      if (frac < 1e-4 || i + 1 >= frames.length) return a;
      const b = frames[i + 1];
      const out = new Float32Array(a.length);
      for (let k = 0; k < out.length; k++) out[k] = a[k] + (b[k] - a[k]) * frac;
      return out;
    },
  };
}

function computeNormals(data: Float32Array, cols: number, rows: number): Float32Array {
  const normals = new Float32Array(cols * rows * 3);
  const idx = (i: number, j: number) => (clamp(j, 0, rows - 1) * cols + clamp(i, 0, cols - 1)) * 3;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = idx(i + 1, j);
      const b = idx(i - 1, j);
      const c = idx(i, j + 1);
      const d = idx(i, j - 1);
      const ux = data[a] - data[b];
      const uy = data[a + 1] - data[b + 1];
      const uz = data[a + 2] - data[b + 2];
      const vx = data[c] - data[d];
      const vy = data[c + 1] - data[d + 1];
      const vz = data[c + 2] - data[d + 2];
      // u x v points upward (-Y) on top face and forward (+Z) on front drape.
      const n = normalize3([uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]);
      const k = idx(i, j);
      normals[k] = n[0];
      normals[k + 1] = n[1];
      normals[k + 2] = n[2];
    }
  }
  return normals;
}

function drawFloorShadow(
  ctx: CanvasRenderingContext2D,
  data: Float32Array,
  floor: number,
  halfDepth: number,
  shadowRgb: RGB,
): void {
  let minX = 1e9;
  let maxX = -1e9;
  let minY = 1e9;
  let maxY = -1e9;
  let hits = 0;
  for (let k = 0; k < data.length; k += 3) {
    if (data[k + 1] > floor - 60) {
      const sx = data[k];
      const sy = data[k + 1] + (data[k + 2] - halfDepth) * CAM_SIN;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
      hits++;
    }
  }
  if (hits <= 6) return;
  ctx.save();
  ctx.filter = 'blur(13px)';
  ctx.fillStyle = rgba(shadowRgb, 0.45);
  ctx.beginPath();
  ctx.ellipse(
    (minX + maxX) * 0.5 + 8,
    (minY + maxY) * 0.5 + 12,
    (maxX - minX) * 0.5 + 16,
    (maxY - minY) * 0.5 + 16,
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.restore();
}

function rasterizeClothImage(
  imageData: ImageData,
  data: Float32Array,
  normals: Float32Array,
  cols: number,
  rows: number,
  halfDepth: number,
  x0: number,
  y0: number,
  scale: number,
  baseRgb: RGB,
  lightRgb: RGB,
  lightDir: Vec3,
  pass: 'back' | 'front' | 'all',
): void {
  const { width: w, height: h, data: out } = imageData;
  const zBuf = new Float32Array(w * h).fill(-1e9);
  const view: Vec3 = [0, -CAM_SIN, CAM_COS];
  const half1 = normalize3([lightDir[0] + view[0], lightDir[1] + view[1], lightDir[2] + view[2]]);
  const half2 = normalize3([
    -lightDir[0] * 0.8 + view[0],
    lightDir[1] * 0.3 + view[1],
    lightDir[2] * 0.4 + view[2],
  ]);
  const screenY = (k: number) => data[k + 1] + (data[k + 2] - halfDepth) * CAM_SIN;

  const rasterTriangle = (a: number, b: number, c: number) => {
    const ax = (data[a] - x0) * scale;
    const ay = (screenY(a) - y0) * scale;
    const bx = (data[b] - x0) * scale;
    const by = (screenY(b) - y0) * scale;
    const cx = (data[c] - x0) * scale;
    const cy = (screenY(c) - y0) * scale;
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-3) return;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
    if (maxX < minX || maxY < minY) return;

    const da = data[a + 2] * CAM_COS - data[a + 1] * CAM_SIN;
    const db = data[b + 2] * CAM_COS - data[b + 1] * CAM_SIN;
    const dc = data[c + 2] * CAM_COS - data[c + 1] * CAM_SIN;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const u = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / area;
        const v = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / area;
        const t = 1 - u - v;
        if (u < -0.004 || v < -0.004 || t < -0.004) continue;
        const depth = da * t + db * v + dc * u;
        const pixel = y * w + x;
        if (depth <= zBuf[pixel]) continue;
        zBuf[pixel] = depth;

        let nx = normals[a] * t + normals[b] * v + normals[c] * u;
        let ny = normals[a + 1] * t + normals[b + 1] * v + normals[c + 1] * u;
        let nz = normals[a + 2] * t + normals[b + 2] * v + normals[c + 2] * u;
        const nd = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= nd;
        ny /= nd;
        nz /= nd;
        const nv = ny * view[1] + nz * view[2];
        const side = nv < 0 ? -1 : 1;
        nx *= side;
        ny *= side;
        nz *= side;
        const vz = clamp(nv * side, 0, 1);

        const nl = nx * lightDir[0] + ny * lightDir[1] + nz * lightDir[2];
        const diff = Math.max(0, nl * 0.72 + 0.28);
        const nh = Math.max(0, nx * half1[0] + ny * half1[1] + nz * half1[2]);
        const nh2 = Math.max(0, nx * half2[0] + ny * half2[1] + nz * half2[2]);
        const b4 = nh * nh * nh * nh;
        const b12 = b4 * b4 * b4;
        const spec = b12 * 0.5 + b12 * b12 * 0.45;
        const invV = 1 - vz;
        const rim = invV * invV * invV * 0.42;
        const f2 = nh2 * nh2;
        const f4 = f2 * f2;
        const fillSpec = f4 * f4 * f4 * f2 * 0.16;
        const weave = 1 + (hash01(x * 37 + y * 113, 7) - 0.5) * 0.05;
        const shade = (0.16 + 0.96 * diff) * (side < 0 ? 0.72 : 1) * weave;
        const sheen = (rim + fillSpec) * 1.5;

        const o = pixel * 4;
        out[o] = baseRgb[0] * (shade + sheen) + lightRgb[0] * spec;
        out[o + 1] = baseRgb[1] * (shade + sheen) + lightRgb[1] * spec;
        out[o + 2] = baseRgb[2] * (shade + sheen) + lightRgb[2] * spec;
        out[o + 3] = 255;
      }
    }
  };

  for (let j = 0; j + 1 < rows; j++) {
    for (let i = 0; i + 1 < cols; i++) {
      const a = (j * cols + i) * 3;
      const b = a + 3;
      const c = a + cols * 3;
      const d = c + 3;
      const zMid = (data[a + 2] + data[d + 2]) * 0.5;
      if (pass === 'back' && zMid >= 0) continue;
      if (pass === 'front' && zMid < 0) continue;
      rasterTriangle(a, b, d);
      rasterTriangle(a, d, c);
    }
  }
}

export function drawCloth(
  ctx: CanvasRenderingContext2D,
  cloth: ClothSimulation,
  frame: number,
  options: ClothDrawOptions,
): void {
  const data = cloth.at(frame);
  const halfDepth = Math.max(1, cloth.thickness * 0.5);
  const cw = ctx.canvas?.width || 1920;
  const ch = ctx.canvas?.height || 1080;

  let x0 = 1e9;
  let x1 = -1e9;
  let y0 = 1e9;
  let y1 = -1e9;
  for (let k = 0; k < data.length; k += 3) {
    const sx = data[k];
    const sy = data[k + 1] + (data[k + 2] - halfDepth) * CAM_SIN;
    if (sx < x0) x0 = sx;
    if (sx > x1) x1 = sx;
    if (sy < y0) y0 = sy;
    if (sy > y1) y1 = sy;
  }
  x0 = Math.max(-120, Math.floor(x0) - 24);
  x1 = Math.min(cw + 120, Math.ceil(x1) + 24);
  y0 = Math.max(-120, Math.floor(y0) - 24);
  y1 = Math.min(ch + 120, Math.ceil(y1) + 30);
  if (x1 - x0 < 4 || y1 - y0 < 4) return;

  const pass = options.pass ?? 'all';
  const baseRgb = parseColor(options.color);
  const lightRgb = parseColor(options.lightColor ?? [255, 238, 218]);
  const shadowRgb = parseColor(options.shadowColor ?? [24, 18, 14]);
  const lightDir = normalize3(options.light);
  const normals = computeNormals(data, cloth.columns, cloth.rows);

  if (pass !== 'front') {
    drawFloorShadow(ctx, data, cloth.floor, halfDepth, shadowRgb);
  }

  const desiredScale = clamp(options.scale ?? 0.8, 0.25, 2);
  const buf = createBufferSurface((x1 - x0) * desiredScale, (y1 - y0) * desiredScale);
  if (buf) {
    const im = buf.ctx.createImageData(buf.canvas.width, buf.canvas.height);
    rasterizeClothImage(
      im,
      data,
      normals,
      cloth.columns,
      cloth.rows,
      halfDepth,
      x0,
      y0,
      desiredScale,
      baseRgb,
      lightRgb,
      lightDir,
      pass,
    );
    buf.ctx.putImageData(im, 0, 0);
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    ctx.filter = 'blur(0.35px)';
    ctx.drawImage(
      buf.canvas,
      x0,
      y0,
      buf.canvas.width / desiredScale,
      buf.canvas.height / desiredScale,
    );
    ctx.restore();
    return;
  }

  const w = Math.ceil(x1 - x0);
  const h = Math.ceil(y1 - y0);
  const im = ctx.createImageData(w, h);
  rasterizeClothImage(
    im,
    data,
    normals,
    cloth.columns,
    cloth.rows,
    halfDepth,
    x0,
    y0,
    1,
    baseRgb,
    lightRgb,
    lightDir,
    pass,
  );
  ctx.putImageData(im, Math.round(x0), Math.round(y0));
}
