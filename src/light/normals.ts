import { clamp, makeImageData, type NormalMapOptions, type PixelBuffer } from './types';

/** Exact 1D squared Euclidean distance transform via parabola lower envelope (O(n)). */
function distanceTransform1D(
  f: Float32Array,
  n: number,
  out: Float32Array,
  v: Int32Array,
  z: Float32Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;

  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) {
      k++;
    }
    const d = q - v[k];
    out[q] = d * d + f[v[k]];
  }
}

/** Exact 2D distance from each opaque pixel to the nearest transparent pixel or image edge. */
function alphaDistanceField(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
): Float32Array {
  // Pad by 1 transparent pixel on every side so silhouettes touching the edge still bevel cleanly.
  const pw = width + 2;
  const ph = height + 2;
  const inf = (pw + ph) * (pw + ph);
  const grid = new Float32Array(pw * ph);

  for (let y = 0; y < height; y++) {
    const row = (y + 1) * pw + 1;
    const srcRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[srcRow + x * 4 + 3] > threshold) {
        grid[row + x] = inf;
      }
    }
  }

  const maxDim = Math.max(pw, ph);
  const line = new Float32Array(maxDim);
  const outLine = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  for (let x = 0; x < pw; x++) {
    for (let y = 0; y < ph; y++) {
      line[y] = grid[y * pw + x];
    }
    distanceTransform1D(line, ph, outLine, v, z);
    for (let y = 0; y < ph; y++) {
      grid[y * pw + x] = outLine[y];
    }
  }

  for (let y = 0; y < ph; y++) {
    const offset = y * pw;
    for (let x = 0; x < pw; x++) {
      line[x] = grid[offset + x];
    }
    distanceTransform1D(line, pw, outLine, v, z);
    for (let x = 0; x < pw; x++) {
      grid[offset + x] = outLine[x];
    }
  }

  const dist = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const padRow = (y + 1) * pw + 1;
    const outRow = y * width;
    for (let x = 0; x < width; x++) {
      const alpha = data[(outRow + x) * 4 + 3];
      if (alpha > threshold) {
        const raw = Math.sqrt(grid[padRow + x]);
        dist[outRow + x] = Math.max(0, raw - (1 - alpha / 255));
      }
    }
  }
  return dist;
}

function sampleMasked(
  field: Float32Array,
  mask: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  fallback: number,
): number {
  if (x < 0 || x >= width || y < 0 || y >= height) {
    return fallback;
  }
  const idx = y * width + x;
  return mask[idx] ? field[idx] : fallback;
}

function sampleZeroOutside(
  field: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  if (x < 0 || x >= width || y < 0 || y >= height) {
    return 0;
  }
  return field[y * width + x];
}

/**
 * Builds a tangent-space normal map from an RGBA cutout's alpha silhouette and luminance detail.
 * Output follows standard normal-map encoding: R = nx, G = ny, B = nz mapped from [-1, 1] to [0, 255],
 * with (128, 128, 255) facing straight at the camera and alpha copied from the source image.
 */
export function normalsFromAlpha(image: PixelBuffer, options: NormalMapOptions = {}): ImageData {
  const { width, height, data } = image;
  const roundness = Math.max(0, options.roundness ?? 0.75);
  const detail = Math.max(0, options.detail ?? 0.35);
  const threshold = options.alphaThreshold ?? 8;

  const count = width * height;
  const dist = alphaDistanceField(data, width, height, threshold);
  const mask = new Uint8Array(count);
  const luma = new Float32Array(count);

  let maxDist = 0;
  for (let i = 0; i < count; i++) {
    const p = i * 4;
    if (data[p + 3] > threshold) {
      mask[i] = 1;
      if (dist[i] > maxDist) {
        maxDist = dist[i];
      }
      luma[i] = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) / 255;
    }
  }

  const dome = new Float32Array(count);
  if (roundness > 0 && maxDist > 0) {
    for (let i = 0; i < count; i++) {
      if (mask[i]) {
        const t = clamp(dist[i] / maxDist, 0, 1);
        dome[i] = Math.sqrt(Math.max(0, 2 * t - t * t)) * maxDist * roundness;
      }
    }
  }

  const out = new Uint8ClampedArray(count * 4);
  const detailGain = detail * 3.0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      const alpha = data[p + 3];
      if (!mask[idx]) {
        out[p] = 128;
        out[p + 1] = 128;
        out[p + 2] = 255;
        out[p + 3] = alpha;
        continue;
      }

      let gx = 0;
      let gy = 0;
      if (roundness > 0 && maxDist > 0) {
        const dTL = sampleZeroOutside(dome, width, height, x - 1, y - 1);
        const dTC = sampleZeroOutside(dome, width, height, x, y - 1);
        const dTR = sampleZeroOutside(dome, width, height, x + 1, y - 1);
        const dML = sampleZeroOutside(dome, width, height, x - 1, y);
        const dMR = sampleZeroOutside(dome, width, height, x + 1, y);
        const dBL = sampleZeroOutside(dome, width, height, x - 1, y + 1);
        const dBC = sampleZeroOutside(dome, width, height, x, y + 1);
        const dBR = sampleZeroOutside(dome, width, height, x + 1, y + 1);
        gx += (-dTL + dTR - 2 * dML + 2 * dMR - dBL + dBR) * 0.125;
        gy += (-dTL - 2 * dTC - dTR + dBL + 2 * dBC + dBR) * 0.125;
      }

      if (detailGain > 0) {
        // Clamp neighbor reads to the silhouette mask so dark edges do not inject bogus bevel cliffs.
        const c = luma[idx];
        const lTL = sampleMasked(luma, mask, width, height, x - 1, y - 1, c);
        const lTC = sampleMasked(luma, mask, width, height, x, y - 1, c);
        const lTR = sampleMasked(luma, mask, width, height, x + 1, y - 1, c);
        const lML = sampleMasked(luma, mask, width, height, x - 1, y, c);
        const lMR = sampleMasked(luma, mask, width, height, x + 1, y, c);
        const lBL = sampleMasked(luma, mask, width, height, x - 1, y + 1, c);
        const lBC = sampleMasked(luma, mask, width, height, x, y + 1, c);
        const lBR = sampleMasked(luma, mask, width, height, x + 1, y + 1, c);
        gx += (-lTL + lTR - 2 * lML + 2 * lMR - lBL + lBR) * 0.125 * detailGain;
        gy += (-lTL - 2 * lTC - lTR + lBL + 2 * lBC + lBR) * 0.125 * detailGain;
      }

      const invLen = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx * invLen;
      const ny = -gy * invLen;
      const nz = invLen;

      out[p] = Math.round((nx + 1) * 127.5);
      out[p + 1] = Math.round((ny + 1) * 127.5);
      out[p + 2] = Math.round((nz + 1) * 127.5);
      out[p + 3] = alpha;
    }
  }

  return makeImageData(width, height, out);
}
