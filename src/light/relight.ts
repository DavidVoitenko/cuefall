import { effectivePower } from './lights';
import { resolveMaterial } from './materials';
import { normalsFromAlpha } from './normals';
import {
  clamp,
  makeImageData,
  type Light,
  type PixelBuffer,
  type Pose,
  type Relighter,
  type RelightOptions,
  type RenderOptions,
  type Rgb,
  type SurfaceProfile,
} from './types';

interface LocalLight {
  x: number;
  y: number;
  z: number;
  radiusSq: number;
  power: number;
  cr: number;
  cg: number;
  cb: number;
  saturation: number;
  sharpness: number;
  tint: number;
}

// Precomputed e^-v table over [0, 8): 4096 steps exceed 8-bit precision while avoiding exp() per pixel.
const EXP_LUT = Float64Array.from({ length: 4096 }, (_, i) => Math.exp(-(i + 0.5) / 512));

function fastExp(v: number): number {
  if (v <= 0) {
    return 1;
  }
  if (v >= 8) {
    return 0;
  }
  return EXP_LUT[(v * 512) | 0];
}

function toLocalLight(
  light: Light,
  frame: number,
  width: number,
  height: number,
  pose: Pose,
  material: SurfaceProfile,
): LocalLight | null {
  const rawPower = effectivePower(light, frame);
  if (rawPower <= 0) {
    return null;
  }
  const [r, g, b] = light.color;
  const maxC = Math.max(r, g, b);
  if (maxC <= 0) {
    return null;
  }

  const power = rawPower * (maxC / 255);
  const cr = r / maxC;
  const cg = g / maxC;
  const cb = b / maxC;
  const saturation = 1 - Math.min(r, g, b) / maxC;

  const scale = Math.max(1e-4, pose.scale);
  const invScale = 1 / scale;
  const ox = pose.pivotX ?? 0.5;
  const oy = pose.pivotY ?? 0.5;

  // Inverse-rotate frame delta into sprite-local pixels so lights stay fixed in world space.
  const dx = light.x - pose.x;
  const dy = light.y - pose.y;
  const cos = Math.cos(pose.angle);
  const sin = Math.sin(pose.angle);
  const rx = dx * cos + dy * sin;
  const ry = -dx * sin + dy * cos;

  const rawX = rx * invScale + ox * width;
  const localX = pose.flipX ? width - rawX : rawX;
  const localY = ry * invScale + oy * height;
  const localZ = light.height * invScale;
  const localR = Math.max(1, light.radius * invScale);

  return {
    x: localX,
    y: localY,
    z: localZ,
    radiusSq: localR * localR,
    power,
    cr,
    cg,
    cb,
    saturation,
    sharpness: Math.max(1, (light.sharpness ?? material.shininess) * 0.5),
    tint:
      (light.tint ?? Math.max(0.16, saturation * 0.72)) * Math.min(1.4, power) * material.colorTint,
  };
}

function accumulateLight(
  light: LocalLight,
  indices: Int32Array,
  coords: Int32Array,
  normals: Float32Array,
  src: Uint8ClampedArray,
  mt: SurfaceProfile,
  shadowBuf: Float32Array,
  tintBuf: Float32Array,
  addBuf: Float32Array,
): void {
  const diffuseK = 0.58 * light.power * 1.25;
  const specK = 0.55 * light.power * mt.specular;
  const rimK = 0.9 * light.power * mt.rim * 2.2;
  const sharp = light.sharpness;
  const tintK = light.tint;
  const met = mt.metallic;
  const nm = 1 - met;
  const specBoost = 1 + met * 0.35;
  const [stR, stG, stB] = mt.specTint;
  const rimMatte = mt.rimTint;
  const lz2 = light.z * light.z;
  const r2 = light.radiusSq;

  for (let j = 0, p = 0; j < indices.length; j++, p += 3) {
    const i = indices[j];
    const x = coords[j * 2];
    const y = coords[j * 2 + 1];
    const nx = normals[p];
    const ny = normals[p + 1];
    const nz = normals[p + 2];

    const dx = light.x - x;
    const dy = light.y - y;
    const d2 = dx * dx + dy * dy + lz2;
    const invD = 1 / Math.sqrt(d2);
    const lx = dx * invD;
    const ly = dy * invD;
    const lz = light.z * invD;

    const atten = 1 / (1 + d2 / r2);
    const nl = nx * lx + ny * ly + nz * lz;
    // Only apply the deviation from flat front illumination so evenly lit cutouts retain their look.
    const q = nl - lz;

    if (q < 0) {
      shadowBuf[j] -= diffuseK * q * (0.45 + 0.55 * atten);
    }

    const lit = nl > 0 ? atten * Math.min(1, nl * 0.7 + 0.3) : 0;
    if (lit > 0 && tintK > 0) {
      const u = tintK * lit;
      tintBuf[p] += u * (1 - light.cr);
      tintBuf[p + 1] += u * (1 - light.cg);
      tintBuf[p + 2] += u * (1 - light.cb);
    }

    let sp = 0;
    if (specK > 0) {
      const hz = lz + 1;
      const nh = (nx * lx + ny * ly + nz * hz) / Math.sqrt(lx * lx + ly * ly + hz * hz);
      if (nh > 0) {
        const t = nh / (sharp - sharp * nh + nh);
        sp = specK * t * t * atten;
      }
    }

    const edge = 1 - nz;
    const rim = rimK * edge * edge * Math.max(0, nx * lx + ny * ly) * atten;

    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const df = ((q > 0 ? diffuseK * q * 1.2 * atten : 0) + tintK * lit * 0.25) / 225;
    const invMax = 1 / Math.max(r, g, b, 1);
    const specScale = sp * specBoost;

    const specR = specScale * (nm + met * r * invMax * stR);
    const specG = specScale * (nm + met * g * invMax * stG);
    const specB = specScale * (nm + met * b * invMax * stB);

    const rimWhite = rim * (1 - rimMatte);
    const rimColor = (rim * rimMatte) / 190;

    addBuf[p] += (rimWhite + (rimColor + df) * r + specR) * light.cr;
    addBuf[p + 1] += (rimWhite + (rimColor + df) * g + specG) * light.cg;
    addBuf[p + 2] += (rimWhite + (rimColor + df) * b + specB) * light.cb;
  }
}

function accumulateSheen(
  t: number,
  width: number,
  height: number,
  coords: Int32Array,
  normals: Float32Array,
  indices: Int32Array,
  src: Uint8ClampedArray,
  mt: SurfaceProfile,
  addBuf: Float32Array,
): void {
  const u0 = -0.35 + 1.75 * t;
  const met = mt.metallic * 0.8;
  const [stR, stG, stB] = mt.specTint;
  const gain = Math.max(0.15, mt.sheen * 1.5);

  for (let j = 0, p = 0; j < indices.length; j++, p += 3) {
    const x = coords[j * 2];
    const y = coords[j * 2 + 1];
    const nx = normals[p];
    const ny = normals[p + 1];
    const u = (x / width) * 0.82 + (y / height) * 0.18 + nx * 0.62 + ny * 0.14 - u0;
    const a = u / 0.085;
    const b = (u + 0.2) / 0.03;
    const band =
      (a * a < 9 ? 0.92 * Math.exp(-a * a) : 0) + (b * b < 9 ? 0.4 * Math.exp(-b * b) : 0);
    if (band < 0.004) {
      continue;
    }
    const intensity = band * gain * 1.25;
    if (met > 0) {
      const i = indices[j];
      const invMax = 1 / Math.max(src[i], src[i + 1], src[i + 2], 1);
      addBuf[p] += intensity * (1 - met + met * src[i] * invMax * stR);
      addBuf[p + 1] += intensity * (1 - met + met * src[i + 1] * invMax * stG);
      addBuf[p + 2] += intensity * (1 - met + met * src[i + 2] * invMax * stB);
    } else {
      addBuf[p] += intensity;
      addBuf[p + 1] += intensity * 0.985;
      addBuf[p + 2] += intensity * 0.94;
    }
  }
}

function accumulateFloorBounce(
  bounce: Rgb,
  width: number,
  height: number,
  coords: Int32Array,
  normals: Float32Array,
  addBuf: Float32Array,
): void {
  const reach = Math.max(1, 0.3 * width);
  const br = bounce[0] / 255;
  const bg = bounce[1] / 255;
  const bb = bounce[2] / 255;
  const count = coords.length >> 1;

  for (let j = 0, p = 0; j < count; j++, p += 3) {
    const ny = normals[p + 1];
    if (ny <= 0) {
      continue;
    }
    const y = coords[j * 2 + 1];
    const q = ny * 0.2 * Math.exp((y - height) / reach);
    addBuf[p] += q * br;
    addBuf[p + 1] += q * bg;
    addBuf[p + 2] += q * bb;
  }
}

function extractNormals(buffer: PixelBuffer): {
  indices: Int32Array;
  coords: Int32Array;
  normals: Float32Array;
} {
  const { width, height, data } = buffer;
  let opaque = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 0) {
      opaque++;
    }
  }

  const indices = new Int32Array(opaque);
  const coords = new Int32Array(opaque * 2);
  const normals = new Float32Array(opaque * 3);

  let j = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] === 0) {
        continue;
      }
      indices[j] = i;
      coords[j * 2] = x;
      coords[j * 2 + 1] = y;
      let nx = data[i] / 127.5 - 1;
      let ny = data[i + 1] / 127.5 - 1;
      const e2 = nx * nx + ny * ny;
      let nz = 0;
      if (e2 >= 1) {
        const inv = 1 / Math.sqrt(e2);
        nx *= inv;
        ny *= inv;
      } else {
        nz = Math.sqrt(1 - e2);
      }
      normals[j * 3] = nx;
      normals[j * 3 + 1] = ny;
      normals[j * 3 + 2] = nz;
      j++;
    }
  }
  return { indices, coords, normals };
}

function copyPixelBuffer(src: PixelBuffer): ImageData {
  const out = new Uint8ClampedArray(src.width * src.height * 4);
  out.set(src.data);
  return makeImageData(src.width, src.height, out);
}

/**
 * Creates a reusable CPU relighter for a single cutout sprite.
 * Normal decoding and opaque-pixel indexing happen once up front; render() runs cleanly in Node or browsers.
 */
export function createRelight(options: RelightOptions): Relighter {
  const { image } = options;
  const { width, height } = image;
  const material = resolveMaterial(options.material);

  const normalMap = options.normals
    ? copyPixelBuffer(options.normals)
    : normalsFromAlpha(image, options.normalOptions);

  if (normalMap.width !== width || normalMap.height !== height) {
    throw new Error(
      `Normal map size (${normalMap.width}x${normalMap.height}) does not match image (${width}x${height})`,
    );
  }

  // Mask opaque indices by source image alpha, using normal vectors from the normal map.
  const srcCopy = new Uint8ClampedArray(width * height * 4);
  srcCopy.set(image.data);

  const mergedForExtract = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < mergedForExtract.length; i += 4) {
    mergedForExtract[i] = normalMap.data[i];
    mergedForExtract[i + 1] = normalMap.data[i + 1];
    mergedForExtract[i + 2] = normalMap.data[i + 2];
    mergedForExtract[i + 3] = srcCopy[i + 3];
  }

  const { indices, coords, normals } = extractNormals({
    width,
    height,
    data: mergedForExtract,
  });

  const opaqueCount = indices.length;
  const shadowBuf = new Float32Array(opaqueCount);
  const tintBuf = new Float32Array(opaqueCount * 3);
  const addBuf = new Float32Array(opaqueCount * 3);

  // Precompute optional stride-subsampled index sets lazily only when step > 1 is requested.
  const strideCache = new Map<
    number,
    { indices: Int32Array; coords: Int32Array; normals: Float32Array; map: Int32Array }
  >();

  function getStrideData(step: 2 | 3) {
    let cached = strideCache.get(step);
    if (cached) {
      return cached;
    }
    const cw = Math.ceil(width / step);
    const ch = Math.ceil(height / step);
    const cellToSample = new Int32Array(cw * ch).fill(-1);
    const subIdx: number[] = [];
    const subCoords: number[] = [];
    const subNorms: number[] = [];

    for (let j = 0; j < opaqueCount; j++) {
      const x = coords[j * 2];
      const y = coords[j * 2 + 1];
      const cell = Math.floor(y / step) * cw + Math.floor(x / step);
      if (cellToSample[cell] === -1) {
        cellToSample[cell] = subIdx.length;
        subIdx.push(indices[j]);
        subCoords.push(x, y);
        subNorms.push(normals[j * 3], normals[j * 3 + 1], normals[j * 3 + 2]);
      }
    }

    const map = new Int32Array(opaqueCount);
    for (let j = 0; j < opaqueCount; j++) {
      const cell = Math.floor(coords[j * 2 + 1] / step) * cw + Math.floor(coords[j * 2] / step);
      map[j] = cellToSample[cell];
    }

    cached = {
      indices: Int32Array.from(subIdx),
      coords: Int32Array.from(subCoords),
      normals: Float32Array.from(subNorms),
      map,
    };
    strideCache.set(step, cached);
    return cached;
  }

  function render(renderOptions: RenderOptions): ImageData {
    const frame = renderOptions.frame ?? 0;
    const pose: Pose = {
      x: renderOptions.pose?.x ?? width * 0.5,
      y: renderOptions.pose?.y ?? height * 0.5,
      angle: renderOptions.pose?.angle ?? 0,
      scale: renderOptions.pose?.scale ?? 1,
      pivotX: renderOptions.pose?.pivotX,
      pivotY: renderOptions.pose?.pivotY,
      flipX: renderOptions.pose?.flipX,
    };

    const activeLights: LocalLight[] = [];
    for (const light of renderOptions.lights) {
      const local = toLocalLight(light, frame, width, height, pose, material);
      if (local) {
        activeLights.push(local);
      }
    }

    const amb = renderOptions.ambient;
    const hasAmbient = amb !== undefined && (amb[0] !== 255 || amb[1] !== 255 || amb[2] !== 255);
    const hasFloor = Boolean(renderOptions.floor?.grounding || renderOptions.floor?.bounce);
    const hasSheen =
      renderOptions.sheen !== undefined && renderOptions.sheen >= 0 && renderOptions.sheen <= 1;

    // Preserve the source buffer byte-for-byte when all lights have zero power and no extra passes apply.
    if (activeLights.length === 0 && !hasAmbient && !hasFloor && !hasSheen) {
      const out = new Uint8ClampedArray(srcCopy.length);
      out.set(srcCopy);
      return makeImageData(width, height, out);
    }

    const step = renderOptions.step ?? 1;
    const activeSet = step === 1 ? { indices, coords, normals, map: null } : getStrideData(step);
    const sampleCount = activeSet.indices.length;

    const sBuf = step === 1 ? shadowBuf : new Float32Array(sampleCount);
    const tBuf = step === 1 ? tintBuf : new Float32Array(sampleCount * 3);
    const aBuf = step === 1 ? addBuf : new Float32Array(sampleCount * 3);
    if (step === 1) {
      sBuf.fill(0);
      tBuf.fill(0);
      aBuf.fill(0);
    }

    for (const light of activeLights) {
      accumulateLight(
        light,
        activeSet.indices,
        activeSet.coords,
        activeSet.normals,
        srcCopy,
        material,
        sBuf,
        tBuf,
        aBuf,
      );
    }

    if (renderOptions.floor?.bounce) {
      accumulateFloorBounce(
        renderOptions.floor.bounce,
        width,
        height,
        activeSet.coords,
        activeSet.normals,
        aBuf,
      );
    }

    if (hasSheen && renderOptions.sheen !== undefined) {
      accumulateSheen(
        renderOptions.sheen,
        width,
        height,
        activeSet.coords,
        activeSet.normals,
        activeSet.indices,
        srcCopy,
        material,
        aBuf,
      );
    }

    const ambR = amb ? amb[0] / 255 : 1;
    const ambG = amb ? amb[1] / 255 : 1;
    const ambB = amb ? amb[2] / 255 : 1;
    const grounding = renderOptions.floor?.grounding
      ? Float64Array.from(
          { length: height },
          (_, y) => 1 - 0.26 * Math.exp((y - height) / (0.07 * height)),
        )
      : null;

    const out = new Uint8ClampedArray(srcCopy.length);
    out.set(srcCopy);

    const depth = material.shadowDepth;
    const map = activeSet.map;

    for (let j = 0; j < opaqueCount; j++) {
      const sIdx = map ? map[j] : j;
      const p = sIdx * 3;
      const i = indices[j];

      let shadow = depth > 0 ? depth * (1 - fastExp(sBuf[sIdx] / depth)) : 0;
      if (grounding) {
        shadow = 1 - (1 - shadow) * grounding[coords[j * 2 + 1]];
      }

      // Cool shadows slightly relative to lit areas for natural contrast.
      const mulR = clamp((1 - shadow * 1.06) * fastExp(tBuf[p]) * ambR, 0, 1);
      const mulG = clamp((1 - shadow) * fastExp(tBuf[p + 1]) * ambG, 0, 1);
      const mulB = clamp((1 - shadow * 0.94) * fastExp(tBuf[p + 2]) * ambB, 0, 1);

      const baseR = srcCopy[i] * mulR;
      const baseG = srcCopy[i + 1] * mulG;
      const baseB = srcCopy[i + 2] * mulB;

      const addR = 1 - fastExp(aBuf[p]);
      const addG = 1 - fastExp(aBuf[p + 1]);
      const addB = 1 - fastExp(aBuf[p + 2]);

      out[i] = Math.round(baseR + (255 - baseR) * addR);
      out[i + 1] = Math.round(baseG + (255 - baseG) * addG);
      out[i + 2] = Math.round(baseB + (255 - baseB) * addB);
      out[i + 3] = srcCopy[i + 3];
    }

    return makeImageData(width, height, out);
  }

  return {
    width,
    height,
    material,
    normals: normalMap,
    render,
  };
}
