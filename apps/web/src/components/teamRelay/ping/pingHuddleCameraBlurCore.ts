/**
 * Downsampled (96x54) portrait segmentation matte generator for camera background blur.
 * Runs purely on CPU with zero external ML downloads so Electron's strict CSP is preserved.
 */

export interface PortraitMaskState {
  /** Normalized face center x in [0, 1]. */
  faceX: number;
  /** Normalized face center y in [0, 1]. */
  faceY: number;
  /** Normalized face radius (relative to frame height). */
  faceRadius: number;
  /** Smoothed alpha matte from the previous frame (0..1 per pixel). */
  prevAlpha: Float32Array | null;
  /** Running border background RGB mean. */
  bgR: number;
  bgG: number;
  bgB: number;
  bgInitialized: boolean;
}

export function createPortraitMaskState(): PortraitMaskState {
  return {
    faceX: 0.5,
    faceY: 0.36,
    faceRadius: 0.17,
    prevAlpha: null,
    bgR: 128,
    bgG: 128,
    bgB: 128,
    bgInitialized: false,
  };
}

function isSkinYCbCr(r: number, g: number, b: number): boolean {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  if (y < 42 || y > 245) return false;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cb >= 77 && cb <= 127 && cr >= 133 && cr <= 175;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Computes a portrait foreground alpha matte into `outRgba` (writes alpha channel `[0..255]`,
 * white RGB) from a downsampled `rgba` frame of size `width x height`.
 */
export function computePortraitMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  state: PortraitMaskState,
  outRgba: Uint8ClampedArray,
): void {
  const total = width * height;
  if (total === 0) return;

  // 1. Track face centroid via YCbCr skin pixels weighted toward the upper-center framing area.
  let skinWeightSum = 0;
  let skinXSum = 0;
  let skinYSum = 0;
  let skinX2Sum = 0;
  let skinY2Sum = 0;
  const xMin = Math.floor(width * 0.1);
  const xMax = Math.ceil(width * 0.9);
  const yMin = Math.floor(height * 0.05);
  const yMax = Math.ceil(height * 0.78);

  for (let y = yMin; y < yMax; y += 1) {
    const ny = y / height;
    for (let x = xMin; x < xMax; x += 1) {
      const idx = (y * width + x) * 4;
      if (!isSkinYCbCr(rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!)) continue;
      const nx = x / width;
      // Mild preference for continuity near the previous face position to ignore hands/background wood.
      const dx = nx - state.faceX;
      const dy = ny - state.faceY;
      const w = 1 / (1 + 4 * (dx * dx + dy * dy));
      skinWeightSum += w;
      skinXSum += nx * w;
      skinYSum += ny * w;
      skinX2Sum += nx * nx * w;
      skinY2Sum += ny * ny * w;
    }
  }

  if (skinWeightSum > total * 0.006) {
    const detectedX = clamp01(skinXSum / skinWeightSum);
    const detectedY = clamp01(skinYSum / skinWeightSum);
    const varY = Math.max(0.004, skinY2Sum / skinWeightSum - detectedY * detectedY);
    const varX = Math.max(0.004, skinX2Sum / skinWeightSum - detectedX * detectedX);
    const detectedRadius = Math.min(0.28, Math.max(0.11, Math.sqrt(varY + varX * 0.6) * 1.45));
    state.faceX = 0.82 * state.faceX + 0.18 * detectedX;
    state.faceY = 0.82 * state.faceY + 0.18 * detectedY;
    state.faceRadius = 0.88 * state.faceRadius + 0.12 * detectedRadius;
  }

  const cx = state.faceX;
  const cy = state.faceY;
  const r = state.faceRadius;
  const aspect = width / height;

  // 2. Sample background border color (top & upper side edges) and core torso/head foreground color.
  let bgRSum = 0;
  let bgGSum = 0;
  let bgBSum = 0;
  let bgCount = 0;
  let fgRSum = 0;
  let fgGSum = 0;
  let fgBSum = 0;
  let fgCount = 0;

  for (let y = 0; y < height; y += 1) {
    const ny = y / height;
    for (let x = 0; x < width; x += 1) {
      const nx = x / width;
      const idx = (y * width + x) * 4;
      const isBorder = ny < 0.08 || (ny < 0.65 && (nx < 0.07 || nx > 0.93));
      if (isBorder) {
        bgRSum += rgba[idx]!;
        bgGSum += rgba[idx + 1]!;
        bgBSum += rgba[idx + 2]!;
        bgCount += 1;
      } else if (
        Math.abs(nx - cx) < (r * 0.7) / aspect &&
        ny > cy + r * 0.6 &&
        ny < Math.min(0.95, cy + r * 2.5)
      ) {
        fgRSum += rgba[idx]!;
        fgGSum += rgba[idx + 1]!;
        fgBSum += rgba[idx + 2]!;
        fgCount += 1;
      }
    }
  }

  if (bgCount > 0) {
    const meanR = bgRSum / bgCount;
    const meanG = bgGSum / bgCount;
    const meanB = bgBSum / bgCount;
    if (!state.bgInitialized) {
      state.bgR = meanR;
      state.bgG = meanG;
      state.bgB = meanB;
      state.bgInitialized = true;
    } else {
      state.bgR = 0.9 * state.bgR + 0.1 * meanR;
      state.bgG = 0.9 * state.bgG + 0.1 * meanG;
      state.bgB = 0.9 * state.bgB + 0.1 * meanB;
    }
  }

  const fgR = fgCount > 0 ? fgRSum / fgCount : 60;
  const fgG = fgCount > 0 ? fgGSum / fgCount : 60;
  const fgB = fgCount > 0 ? fgBSum / fgCount : 60;

  // 3. Evaluate raw per-pixel foreground probability: silhouette prior + color separation.
  const raw = new Float32Array(total);
  const headRx = (r * 1.18) / aspect;
  const headRy = r * 1.48;
  const headCy = cy - r * 0.15; // Extend upward to include hair and caps/hats.
  const torsoTop = cy + r * 0.45;
  const torsoRx = (r * 2.45) / aspect;
  const torsoRy = Math.max(0.35, 1.15 - torsoTop);

  for (let y = 0; y < height; y += 1) {
    const ny = y / height;
    for (let x = 0; x < width; x += 1) {
      const nx = x / width;
      const p = y * width + x;
      const idx = p * 4;

      // Head ellipse distance (<= 1 is inside head/hat).
      const hdx = (nx - cx) / headRx;
      const hdy = (ny - headCy) / headRy;
      const headDist = Math.sqrt(hdx * hdx + hdy * hdy);
      const headPrior = 1 - smoothstep(0.75, 1.28, headDist);

      // Shoulders + torso dome extending down to the bottom of the frame.
      let torsoPrior = 0;
      if (ny >= torsoTop - r * 0.35) {
        const tdx = (nx - cx) / torsoRx;
        const tdy = Math.min(0, (ny - (torsoTop + torsoRy * 0.85)) / torsoRy);
        const torsoDist = Math.sqrt(tdx * tdx + tdy * tdy);
        torsoPrior = 1 - smoothstep(0.72, 1.22, torsoDist);
      }

      const spatialPrior = Math.max(headPrior, torsoPrior);
      if (spatialPrior < 0.02) {
        raw[p] = 0;
        continue;
      }

      const pr = rgba[idx]!;
      const pg = rgba[idx + 1]!;
      const pb = rgba[idx + 2]!;
      const bgDist = Math.sqrt(
        (pr - state.bgR) * (pr - state.bgR) +
          (pg - state.bgG) * (pg - state.bgG) +
          (pb - state.bgB) * (pb - state.bgB),
      );
      const fgDist = Math.sqrt(
        (pr - fgR) * (pr - fgR) + (pg - fgG) * (pg - fgG) + (pb - fgB) * (pb - fgB),
      );
      const skinBoost = isSkinYCbCr(pr, pg, pb) ? 0.35 : 0;
      // Color contrast refines the boundary band around head/shoulders without ever punching holes in the core.
      const colorScore = clamp01(0.5 + (bgDist - fgDist) / 140 + skinBoost);
      const coreLock = smoothstep(0.65, 0.92, spatialPrior);
      raw[p] = Math.max(coreLock, spatialPrior * (0.45 + 0.55 * colorScore));
    }
  }

  // 4. 3x3 spatial blur + temporal EMA for silky, flicker-free edges.
  if (!state.prevAlpha || state.prevAlpha.length !== total) {
    state.prevAlpha = new Float32Array(raw);
  }
  const prev = state.prevAlpha;
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let acc = 0;
      let count = 0;
      for (let sy = y0; sy <= y1; sy += 1) {
        const row = sy * width;
        for (let sx = x0; sx <= x1; sx += 1) {
          acc += raw[row + sx]!;
          count += 1;
        }
      }
      const spatial = acc / count;
      const p = y * width + x;
      const smoothed = 0.55 * prev[p]! + 0.45 * spatial;
      prev[p] = smoothed;
      const alpha = Math.round(smoothstep(0.28, 0.72, smoothed) * 255);
      const outIdx = p * 4;
      outRgba[outIdx] = 255;
      outRgba[outIdx + 1] = 255;
      outRgba[outIdx + 2] = 255;
      outRgba[outIdx + 3] = alpha;
    }
  }
}
