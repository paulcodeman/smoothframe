import { clamp, type Raster, type Field, type Flow } from "./types";

function pyramid(image: Raster) {
  const { width, height, data } = image;
  const pixels = new Float32Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = data[i + 3] / 255;
    for (let channel = 0; channel < 3; channel++)
      pixels[i + channel] = (data[i + channel] * alpha) / 255;
    pixels[i + 3] = alpha;
  }
  const levels = [{ width, height, pixels }];
  while (Math.min(levels.at(-1)!.width, levels.at(-1)!.height) >= 24) {
    const previous = levels.at(-1)!;
    const w = Math.ceil(previous.width / 2),
      h = Math.ceil(previous.height / 2);
    const reduced = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const px = x * 2,
          py = y * 2;
        for (let j = py; j < Math.min(previous.height, py + 2); j++) {
          for (let i = px; i < Math.min(previous.width, px + 2); i++) {
            const area =
              Math.min(2, previous.height - py) *
              Math.min(2, previous.width - px);
            for (let c = 0; c < 4; c++)
              reduced[(y * w + x) * 4 + c] +=
                previous.pixels[(j * previous.width + i) * 4 + c] / area;
          }
        }
      }
    levels.push({ width: w, height: h, pixels: reduced });
  }
  return levels;
}
type Level = ReturnType<typeof pyramid>[number];
export type MatchFactory = (a: Level[], b: Level[]) => typeof match;

function alphaCenter(level: Level) {
  let x = 0,
    y = 0,
    mass = 0;
  for (let row = 0; row < level.height; row++) {
    for (let column = 0; column < level.width; column++) {
      const alpha = level.pixels[(row * level.width + column) * 4 + 3];
      x += column * alpha;
      y += row * alpha;
      mass += alpha;
    }
  }
  return { x: x / Math.max(1, mass), y: y / Math.max(1, mass), mass };
}

// Match premultiplied RGBA patches from coarse to fine. Transparent samples
// outside the image let a moving silhouette cross the edge of the frame.
function match(
  a: Level,
  b: Level,
  x: number,
  y: number,
  dx: number,
  dy: number,
  radius: number,
) {
  let sum = 0,
    coverage = 0;
  for (let j = -radius; j <= radius; j++)
    for (let i = -radius; i <= radius; i++) {
      const ax = x + i,
        ay = y + j,
        bx = ax + dx,
        by = ay + dy;
      const ai =
        ax >= 0 && ay >= 0 && ax < a.width && ay < a.height
          ? (ay * a.width + ax) * 4
          : -1;
      const bi =
        bx >= 0 && by >= 0 && bx < b.width && by < b.height
          ? (by * b.width + bx) * 4
          : -1;
      if (ai === -1) continue;
      const aa = a.pixels[ai + 3],
        ab = bi < 0 ? 0 : b.pixels[bi + 3];
      coverage += Math.max(aa, ab);
      if (aa + ab === 0) continue;
      sum += 2 * Math.abs(aa - ab);
      for (let c = 0; c < 3; c++)
        sum += Math.abs(a.pixels[ai + c] - (bi < 0 ? 0 : b.pixels[bi + c]));
    }
  return sum / Math.max(coverage * 5, 1);
}

function registrationCost(a: Level, b: Level, dx: number, dy: number) {
  const stride = Math.max(1, Math.floor(Math.max(a.width, a.height) / 40));
  let cost = 0,
    mass = 0;
  for (let y = -stride; y < a.height + stride; y += stride) {
    for (let x = -stride; x < a.width + stride; x += stride) {
      const bx = x + dx,
        by = y + dy;
      const ai =
        x >= 0 && y >= 0 && x < a.width && y < a.height
          ? (y * a.width + x) * 4
          : -1;
      const bi =
        bx >= 0 && by >= 0 && bx < b.width && by < b.height
          ? (by * b.width + bx) * 4
          : -1;
      const aa = ai < 0 ? 0 : a.pixels[ai + 3],
        ab = bi < 0 ? 0 : b.pixels[bi + 3];
      if (aa + ab === 0) continue;
      mass += Math.max(aa, ab);
      cost += 2 * Math.abs(aa - ab);
      for (let c = 0; c < 3; c++)
        cost += Math.abs(
          (ai < 0 ? 0 : a.pixels[ai + c]) - (bi < 0 ? 0 : b.pixels[bi + c]),
        );
    }
  }
  return cost / Math.max(mass * 5, 1);
}

function register(a: Level[], b: Level[]) {
  const start = alphaCenter(a[0]),
    end = alphaCenter(b[0]);
  const stableSilhouette =
    Math.min(start.mass, end.mass) > 0.87 * Math.max(start.mass, end.mass);
  const scale = 2 ** (a.length - 1);
  let x = stableSilhouette ? Math.round((end.x - start.x) / scale) : 0;
  let y = stableSilhouette ? Math.round((end.y - start.y) / scale) : 0;
  let score = Infinity;
  for (let level = a.length - 1; level >= 0; level--) {
    const coarse = level === a.length - 1;
    const startX = coarse ? x : x * 2,
      startY = coarse ? y : y * 2;
    const search = coarse ? 4 : 2;
    score = Infinity;
    for (let j = -search; j <= search; j++) {
      for (let i = -search; i <= search; i++) {
        const dx = startX + i,
          dy = startY + j;
        const error =
          registrationCost(a[level], b[level], dx, dy) +
          (0.00005 * (dx * dx + dy * dy)) / a[level].width;
        if (error < score) {
          x = dx;
          y = dy;
          score = error;
        }
      }
    }
  }
  return { x, y, score };
}

function outlineAgreement(a: Level, b: Level, dx: number, dy: number) {
  let from = 0,
    to = 0,
    shared = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const offset = (y * a.width + x) * 4 + 3;
      if (b.pixels[offset] >= 0.5) to++;
      if (a.pixels[offset] < 0.5) continue;
      from++;
      const u = x + dx,
        v = y + dy;
      if (
        u >= 0 &&
        v >= 0 &&
        u < b.width &&
        v < b.height &&
        b.pixels[(v * b.width + u) * 4 + 3] >= 0.5
      )
        shared++;
    }
  }
  if (!shared || Math.max(from, to) >= a.width * a.height * 0.98) return 0;
  return clamp((shared / (from + to - shared) - 0.92) / 0.065);
}

function nearOutline(image: Level, x: number, y: number, radius: number) {
  for (let dy = -radius; dy <= radius; dy += radius) {
    for (let dx = -radius; dx <= radius; dx += radius) {
      const u = x + dx,
        v = y + dy;
      if (
        u < 0 ||
        v < 0 ||
        u >= image.width ||
        v >= image.height ||
        image.pixels[(v * image.width + u) * 4 + 3] < 0.5
      )
        return true;
    }
  }
  return false;
}

function colorDistance(a: Level, b: Level, i: number, j: number) {
  return (
    (Math.abs(a.pixels[i] - b.pixels[j]) +
      Math.abs(a.pixels[i + 1] - b.pixels[j + 1]) +
      Math.abs(a.pixels[i + 2] - b.pixels[j + 2])) /
    3
  );
}

export const softAlpha = {
  ceiling: 0.62,
  range: 0.18,
  errorFloor: 0.025,
  errorRange: 0.1,
  support: 0.05,
};

export function hasStationarySoftAlpha(a: Raster, b: Raster) {
  let total = 0,
    disagreement = 0,
    samples = 0;
  for (let y = 0; y < a.height; y += 2)
    for (let x = 0; x < a.width; x += 2) {
      const i = (y * a.width + x) * 4;
      const left = a.data[i + 3] / 255,
        right = b.data[i + 3] / 255;
      const alpha = Math.max(left, right);
      if (alpha < 0.04 || alpha > softAlpha.ceiling - softAlpha.range) continue;
      samples++;
      total += alpha;
      disagreement += Math.abs(left - right);
      for (let c = 0; c < 3; c++)
        disagreement +=
          Math.abs(a.data[i + c] * left - b.data[i + c] * right) / 765;
    }
  // Match a coherent translucent layer in source coordinates. Sparse
  // antialiased edges and a translucent layer that moves have weaker support.
  return (
    samples >= Math.max(12, a.width * a.height * 0.002) &&
    disagreement < total * 0.12
  );
}

function registerInterior(
  a: Level,
  b: Level,
  shiftX: number,
  shiftY: number,
  step: number,
) {
  const stride = Math.max(2, Math.floor(Math.max(a.width, a.height) / 70));
  const samples: Array<{
    x: number;
    y: number;
    index: number;
    weight: number;
  }> = [];
  let base = 0;
  for (let y = 0; y < a.height; y += stride) {
    for (let x = 0; x < a.width; x += stride) {
      const u = x + shiftX,
        v = y + shiftY;
      if (u < 0 || v < 0 || u >= b.width || v >= b.height) continue;
      const i = (y * a.width + x) * 4,
        j = (v * b.width + u) * 4;
      if (a.pixels[i + 3] < 0.95 || b.pixels[j + 3] < 0.95) continue;
      const error = colorDistance(a, b, i, j);
      if (error <= 0.08) continue;
      const weight = error - 0.08;
      samples.push({ x, y, index: i, weight });
      base += weight * error;
    }
  }
  if (samples.length < 12) return;
  const range = Math.min(16, step * 2);
  let best = base,
    x = shiftX,
    y = shiftY;
  const tryShift = (dx: number, dy: number) => {
    let score = 0;
    for (const sample of samples) {
      const u = sample.x + dx,
        v = sample.y + dy;
      const j = (v * b.width + u) * 4;
      const valid = u >= 0 && v >= 0 && u < b.width && v < b.height;
      const error =
        valid && b.pixels[j + 3] >= 0.9
          ? colorDistance(a, b, sample.index, j)
          : 1;
      score += sample.weight * error;
      if (score > best) return;
    }
    if (score < best) {
      best = score;
      x = dx;
      y = dy;
    }
  };
  for (let j = -range; j <= range; j += 2)
    for (let i = -range; i <= range; i += 2) tryShift(shiftX + i, shiftY + j);
  const coarseX = x,
    coarseY = y;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) tryShift(coarseX + i, coarseY + j);
  if (best < base * 0.35) return { x, y };
}

function estimate(
  a: Level[],
  b: Level[],
  step: number,
  patchCost: typeof match,
) {
  const columns = Math.ceil((a[0].width - 1) / step) + 1,
    rows = Math.ceil((a[0].height - 1) / step) + 1;
  const vectors = new Float32Array(columns * rows * 3);
  const global = register(a, b);
  const rigid = clamp((0.105 - global.score) / 0.07);
  const shiftX = global.x,
    shiftY = global.y;
  const outline = outlineAgreement(a[0], b[0], shiftX, shiftY);
  const interior =
    outline > 0.9 && global.score > 0.025
      ? registerInterior(a[0], b[0], shiftX, shiftY, step)
      : undefined;
  for (let gy = 0; gy < rows; gy++)
    for (let gx = 0; gx < columns; gx++) {
      let dx = 0,
        dy = 0,
        score = 0;
      for (let level = a.length - 1; level >= 0; level--) {
        const src = a[level],
          dst = b[level],
          factor = 2 ** level;
        const x = Math.min(src.width - 1, Math.round((gx * step) / factor));
        const y = Math.min(src.height - 1, Math.round((gy * step) / factor));
        const search = level === a.length - 1 ? 4 : 2;
        const priorX = Math.round(shiftX / factor);
        const priorY = Math.round(shiftY / factor);
        const baseX = level === a.length - 1 ? priorX : dx * 2,
          baseY = level === a.length - 1 ? priorY : dy * 2;
        let best = Infinity;
        for (let j = -search; j <= search; j++)
          for (let i = -search; i <= search; i++) {
            const mx = baseX + i,
              my = baseY + j;
            const error = patchCost(
              src,
              dst,
              x,
              y,
              mx,
              my,
              level === 0 ? 4 : 2,
            );
            const cost =
              error +
              0.0008 * (i * i + j * j) +
              (0.0004 + rigid * 0.003) *
                (Math.abs(mx - priorX) + Math.abs(my - priorY));
            if (cost < best) {
              best = cost;
              dx = mx;
              dy = my;
              score = error;
            }
          }
      }
      const offset = (gy * columns + gx) * 3;
      // When the translated masks already agree, trust that shift near the
      // silhouette. Color changes inside the shape still retain local flow.
      const rigidity =
        outline > rigid && nearOutline(a[0], gx * step, gy * step, step)
          ? outline
          : rigid;
      vectors[offset] = dx + rigidity * (shiftX - dx);
      vectors[offset + 1] = dy + rigidity * (shiftY - dy);
      vectors[offset + 2] = clamp(1 - score * 2 * (1 - rigidity));
    }
  return { field: { columns, rows, step, vectors }, global, interior };
}

export function readVector(
  field: Field,
  x: number,
  y: number,
  out = new Float32Array(3),
) {
  const gx = clamp(x / field.step, 0, field.columns - 1),
    gy = clamp(y / field.step, 0, field.rows - 1);
  const x0 = Math.floor(gx),
    y0 = Math.floor(gy),
    x1 = Math.min(x0 + 1, field.columns - 1),
    y1 = Math.min(y0 + 1, field.rows - 1);
  const fx = gx - x0,
    fy = gy - y0;
  for (let c = 0; c < 3; c++) {
    const v = field.vectors;
    const top =
      v[(y0 * field.columns + x0) * 3 + c] * (1 - fx) +
      v[(y0 * field.columns + x1) * 3 + c] * fx;
    const bottom =
      v[(y1 * field.columns + x0) * 3 + c] * (1 - fx) +
      v[(y1 * field.columns + x1) * 3 + c] * fx;
    out[c] = top * (1 - fy) + bottom * fy;
  }
  return out;
}

export function hasAmbiguousInteriorMotion(
  from: Raster,
  to: Raster,
  flow: Flow,
  fieldWidth = from.width,
  fieldHeight = from.height,
) {
  if (flow.regional) return false;
  const stride = Math.max(
    1,
    Math.floor(Math.max(from.width, from.height) / 128),
  );
  const vector = new Float32Array(3);
  let common = 0,
    stable = 0,
    changed = 0,
    uncertain = 0;
  for (let y = 0; y < from.height; y += stride) {
    for (let x = 0; x < from.width; x += stride) {
      const i = (y * from.width + x) * 4;
      if (from.data[i + 3] < 220 || to.data[i + 3] < 220) continue;
      common++;
      const difference =
        Math.abs(from.data[i] - to.data[i]) +
        Math.abs(from.data[i + 1] - to.data[i + 1]) +
        Math.abs(from.data[i + 2] - to.data[i + 2]);
      if (difference < 6) stable++;
      if (difference < 60) continue;
      changed++;
      const sx = ((x + 0.5) * fieldWidth) / from.width - 0.5;
      const sy = ((y + 0.5) * fieldHeight) / from.height - 0.5;
      const forward = readVector(flow.forward, sx, sy, vector)[2];
      const backward = readVector(flow.backward, sx, sy, vector)[2];
      if (Math.min(forward, backward) < 0.45) uncertain++;
    }
  }
  // Stationary areas can dominate a silhouette score even when most of the
  // changing texture has no reliable correspondence (e.g. repeating teeth).
  return (
    stable >= common * 0.55 &&
    changed >= Math.max(12, common * 0.08) &&
    uncertain >= changed * 0.72
  );
}

export const mixTuning = {
  varianceFloor: 0.012,
  varianceRange: 0.12,
  confidenceCeiling: 0.82,
  confidenceRange: 0.42,
  detailFloor: 0.003,
  detailRange: 0.045,
};

export function opaqueCoverage(image: Raster, stride = 1) {
  let opaque = 0;
  for (let y = 0; y < image.height; y += stride)
    for (let x = 0; x < image.width; x += stride)
      if (image.data[(y * image.width + x) * 4 + 3] >= 220) opaque++;
  return (
    opaque /
    (Math.ceil(image.width / stride) * Math.ceil(image.height / stride))
  );
}

export function isStationary(flow: Flow) {
  return (
    !flow.regional &&
    [flow.forward, flow.backward].every(({ vectors }) => {
      for (let i = 0; i < vectors.length; i += 3)
        if (vectors[i] || vectors[i + 1] || vectors[i + 2] !== 1) return false;
      return true;
    })
  );
}

export function sequenceHoldReason(from: Raster, to: Raster, flow?: Flow) {
  if (flow && hasAmbiguousInteriorMotion(from, to, flow))
    return "ambiguous-interior";
  const stride = Math.max(from.width, from.height) >= 192 ? 2 : 1;
  const minimumCoverage = 0.84;
  const ratio = (step: number) => {
    const expected =
      (opaqueCoverage(from, step) + opaqueCoverage(to, step)) / 2;
    if (!expected) return 1;
    return (
      opaqueCoverage(
        interpolate(from, to, 0.5, flow, 0, undefined, step),
        step,
      ) / expected
    );
  };
  const preliminary = ratio(stride);
  if (
    (stride > 1 && Math.abs(preliminary - minimumCoverage) < 0.08
      ? ratio(1)
      : preliminary) < minimumCoverage
  )
    return "opacity-loss";
}

export function estimateFlow(
  from: Raster,
  to: Raster,
  step = 10,
  createMatcher?: MatchFactory,
): Flow {
  let added = 0,
    removed = 0,
    colorError = 0,
    sharedAlpha = 0,
    unchangedAlpha = 0;
  for (let i = 0; i < from.data.length; i += 4) {
    const a = from.data[i + 3],
      b = to.data[i + 3];
    if (b > a) added += b - a;
    else removed += a - b;
    const overlap = Math.min(a, b);
    if (!overlap) continue;
    sharedAlpha += overlap;
    const difference =
      Math.abs(from.data[i] - to.data[i]) +
      Math.abs(from.data[i + 1] - to.data[i + 1]) +
      Math.abs(from.data[i + 2] - to.data[i + 2]);
    colorError += overlap * difference;
    if (a === b && difference === 0) unchangedAlpha += overlap;
  }
  // A one-sided alpha change over matching colors is a reveal or fade.
  // Preserve its geometry instead of matching the moving alpha boundary.
  if (
    Math.min(added, removed) <= 0.02 * Math.max(added, removed) &&
    colorError <= sharedAlpha * 0.75
  ) {
    const columns = Math.ceil((from.width - 1) / step) + 1;
    const rows = Math.ceil((from.height - 1) / step) + 1;
    const vectors = new Float32Array(columns * rows * 3);
    for (let i = 2; i < vectors.length; i += 3) vectors[i] = 1;
    return {
      forward: { columns, rows, step, vectors },
      backward: { columns, rows, step, vectors: vectors.slice() },
    };
  }
  const a = pyramid(from),
    b = pyramid(to);
  const patchCost = createMatcher?.(a, b) ?? match;
  // When much of the visible content stays the same, weak local matches may
  // come from repeating details rather than motion of the whole subject.
  const stability = clamp(
    (unchangedAlpha / Math.max(sharedAlpha, 1) - 0.4) / 0.2,
  );
  const first = estimate(a, b, step, patchCost);
  const second = estimate(b, a, step, patchCost);
  const forward = first.field,
    backward = second.field;
  const reverse = new Float32Array(3);
  for (const [field, other] of [
    [forward, backward],
    [backward, forward],
  ]) {
    for (let i = 0; i < field.vectors.length; i += 3) {
      const x = ((i / 3) % field.columns) * field.step,
        y = Math.floor(i / 3 / field.columns) * field.step;
      const dx = field.vectors[i],
        dy = field.vectors[i + 1];
      readVector(other, x + dx, y + dy, reverse);
      const error = Math.hypot(dx + reverse[0], dy + reverse[1]);
      const relativeError = error / (2 + 0.2 * Math.hypot(dx, dy));
      const inconsistent = Math.max(
        0,
        3 * relativeError * relativeError - relativeError,
      );
      const penalty = relativeError + stability * inconsistent;
      field.vectors[i + 2] *= 1 / (1 + penalty);
    }
  }
  const regional =
    first.interior &&
    second.interior &&
    Math.hypot(
      first.interior.x + second.interior.x,
      first.interior.y + second.interior.y,
    ) <= 2 &&
    Math.hypot(
      first.global.x + second.global.x,
      first.global.y + second.global.y,
    ) <= 2
      ? {
          outer: {
            x: (first.global.x - second.global.x) / 2,
            y: (first.global.y - second.global.y) / 2,
          },
          inner: {
            x: (first.interior.x - second.interior.x) / 2,
            y: (first.interior.y - second.interior.y) / 2,
          },
          stationarySoftAlpha: hasStationarySoftAlpha(from, to),
        }
      : undefined;
  return { forward, backward, regional };
}

function sample(image: Raster, x: number, y: number, out: Float32Array) {
  out.fill(0);
  const left = Math.floor(x),
    top = Math.floor(y),
    fractionX = x - left,
    fractionY = y - top;
  const { width, height, data } = image;
  for (let j = top; j <= top + 1; j++)
    for (let i = left; i <= left + 1; i++) {
      if (i < 0 || j < 0 || i >= width || j >= height) continue;
      const index = (j * width + i) * 4;
      const weightedAlpha =
        data[index + 3] *
        (i === left ? 1 - fractionX : fractionX) *
        (j === top ? 1 - fractionY : fractionY);
      if (!weightedAlpha) continue;
      out[0] += data[index] * weightedAlpha;
      out[1] += data[index + 1] * weightedAlpha;
      out[2] += data[index + 2] * weightedAlpha;
      out[3] += weightedAlpha;
    }
}

function sampleDistance(a: Float32Array, b: Float32Array) {
  return (
    ((Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) /
      65025 +
      Math.abs(a[3] - b[3]) / 255) /
    4
  );
}

function sharedContrast(
  centerA: Float32Array,
  centerB: Float32Array,
  neighborA: Float32Array,
  neighborB: Float32Array,
) {
  let contrast = 0;
  for (let c = 0; c < 3; c++) {
    const a = centerA[c] - neighborA[c];
    const b = centerB[c] - neighborB[c];
    if (a * b > 0) contrast += Math.min(Math.abs(a), Math.abs(b));
  }
  return contrast / (3 * 65025);
}

const regionOffsets = [
  [-3, 0],
  [3, 0],
  [0, -3],
  [0, 3],
];

function regionalFrame(
  a: Raster,
  b: Raster,
  progress: number,
  region: NonNullable<Flow["regional"]>,
  detail: number,
  data: Uint8ClampedArray<ArrayBuffer>,
  stride: number,
): Raster {
  const { width, height } = a;
  const remaining = 1 - progress;
  const outerA = new Float32Array(4),
    outerB = new Float32Array(4);
  const innerA = new Float32Array(4),
    innerB = new Float32Array(4);
  const left = new Float32Array(4),
    right = new Float32Array(4);
  const fixedA = new Float32Array(4),
    fixedB = new Float32Array(4);
  const softWeight = (alpha: number) =>
    clamp((softAlpha.ceiling - alpha / 255) / softAlpha.range);
  const heldPhase = (from: Float32Array, to: Float32Array) =>
    progress +
    ((progress <= 0.5 ? 0 : 1) - progress) *
      detail *
      0.3 *
      clamp((sampleDistance(from, to) - 0.04) / 0.12);
  const cost = (
    x: number,
    y: number,
    shift: { x: number; y: number },
    centerA: Float32Array,
    centerB: Float32Array,
  ) => {
    sample(a, x - shift.x * progress, y - shift.y * progress, left);
    sample(b, x + shift.x * remaining, y + shift.y * remaining, right);
    // Two flat pixels can match by accident. Reward an edge that lines up
    // in both sources so a thin feature survives the choice of motion.
    return (
      sampleDistance(left, right) -
      0.25 * sharedContrast(centerA, centerB, left, right)
    );
  };
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      sample(
        a,
        x - region.outer.x * progress,
        y - region.outer.y * progress,
        outerA,
      );
      sample(
        b,
        x + region.outer.x * remaining,
        y + region.outer.y * remaining,
        outerB,
      );
      let innerWeight = 0;
      if (Math.min(outerA[3], outerB[3]) > 204) {
        sample(
          a,
          x - region.inner.x * progress,
          y - region.inner.y * progress,
          innerA,
        );
        sample(
          b,
          x + region.inner.x * remaining,
          y + region.inner.y * remaining,
          innerB,
        );
        const opacity = Math.min(outerA[3], outerB[3], innerA[3], innerB[3]);
        if (
          opacity > 204 &&
          sampleDistance(outerA, innerA) + sampleDistance(outerB, innerB) >
            0.008
        ) {
          let advantage =
            sampleDistance(outerA, outerB) - sampleDistance(innerA, innerB);
          for (const [dx, dy] of regionOffsets)
            advantage +=
              cost(x + dx, y + dy, region.outer, outerA, outerB) -
              cost(x + dx, y + dy, region.inner, innerA, innerB);
          innerWeight =
            clamp(advantage / 0.175) * clamp((opacity / 255 - 0.8) / 0.17);
        }
      }
      const outerWeight = 1 - innerWeight;
      const outerPhase = heldPhase(outerA, outerB);
      const innerPhase = innerWeight ? heldPhase(innerA, innerB) : progress;
      let fixedWeight = 0,
        fixedPhase = progress;
      if (region.stationarySoftAlpha) {
        const open = softWeight(Math.max(outerA[3], outerB[3]));
        if (open) {
          sample(a, x, y, fixedA);
          sample(b, x, y, fixedB);
          const visibleA = softWeight(fixedA[3]),
            visibleB = softWeight(fixedB[3]);
          const total = visibleA * remaining + visibleB * progress;
          if (total) {
            const alphaError = Math.abs(fixedA[3] - fixedB[3]) / 255;
            const error =
              (4 * sampleDistance(fixedA, fixedB) + 2 * alphaError) / 3;
            const uncertainty = clamp(
              (error - softAlpha.errorFloor) / softAlpha.errorRange,
            );
            const support = clamp(
              Math.max(fixedA[3] * visibleA, fixedB[3] * visibleB) /
                (255 * softAlpha.support),
            );
            fixedWeight =
              open *
              Math.max(visibleA, visibleB) *
              support *
              (1 - uncertainty * Math.min(visibleA, visibleB));
            fixedPhase = (visibleB * progress) / total;
          }
        }
      }
      const outerLeft = outerWeight * (1 - fixedWeight) * (1 - outerPhase),
        outerRight = outerWeight * (1 - fixedWeight) * outerPhase,
        innerLeft = innerWeight * (1 - innerPhase),
        innerRight = innerWeight * innerPhase,
        fixedLeft = fixedWeight * (1 - fixedPhase),
        fixedRight = fixedWeight * fixedPhase;
      const alpha =
        outerLeft * outerA[3] +
        outerRight * outerB[3] +
        innerLeft * innerA[3] +
        innerRight * innerB[3] +
        fixedLeft * fixedA[3] +
        fixedRight * fixedB[3];
      const i = (y * width + x) * 4;
      if (alpha > 0) {
        for (let c = 0; c < 3; c++)
          data[i + c] =
            (outerLeft * outerA[c] +
              outerRight * outerB[c] +
              innerLeft * innerA[c] +
              innerRight * innerB[c] +
              fixedLeft * fixedA[c] +
              fixedRight * fixedB[c]) /
            alpha;
      } else data.fill(0, i, i + 3);
      data[i + 3] = alpha;
    }
  }
  return { width, height, data };
}

type Warp = { field: Field; amount: number };
type Displacement = { x: number; y: number };

function solveWarp(
  warps: Warp[],
  weight: number,
  x: number,
  y: number,
  out: Float32Array<ArrayBuffer>,
) {
  let dx = 0,
    dy = 0,
    confidence = 1;
  for (let pass = 0; pass < 2; pass++) {
    let nextX = 0,
      nextY = 0,
      certainty = 0;
    for (const { field, amount } of warps) {
      readVector(field, x - dx, y - dy, out);
      nextX += out[0] * amount;
      nextY += out[1] * amount;
      certainty += out[2] * amount;
    }
    dx = nextX;
    dy = nextY;
    confidence = certainty / weight;
  }
  out[0] = dx;
  out[1] = dy;
  out[2] = confidence;
}

function inversePoseField(warps: Warp[], width: number, height: number) {
  const step = Math.min(...warps.map(({ field }) => field.step)) / 2;
  const columns = Math.ceil((width - 1) / step) + 1;
  const rows = Math.ceil((height - 1) / step) + 1;
  const vectors = new Float32Array(columns * rows * 3);
  const sample = new Float32Array(3);
  const weight = warps.reduce((sum, warp) => sum + warp.amount, 0);
  // Pose weights are constant for a frame. Solve the inverse warp on a
  // finer grid once per pose, then sample that grid while drawing pixels.
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < columns; i++) {
      solveWarp(warps, weight, i * step, j * step, sample);
      vectors.set(sample, (j * columns + i) * 3);
    }
  return { step, columns, rows, vectors };
}

export function compose(
  sources: Array<{
    image: Raster;
    weight: number;
    warps: Warp[];
    regional?: { outer: Displacement; inner: Displacement };
  }>,
  detail?: { index: number; amount: number },
  output?: Uint8ClampedArray<ArrayBuffer>,
  stride = 1,
  grid?: {
    fieldWidth: number;
    fieldHeight: number;
    stationarySoftAlpha: boolean;
    sharpness?: number;
    renderWidth?: number;
    renderHeight?: number;
  },
): Raster {
  const { width: sourceWidth, height: sourceHeight } = sources[0].image;
  const width = grid?.renderWidth ?? sourceWidth;
  const height = grid?.renderHeight ?? sourceHeight;
  const regional = sources.every(
    (source) => source.weight <= 0 || source.regional,
  );
  const inputs = sources
    .map((source, index) => ({
      ...source,
      reference: index === detail?.index,
      warpWeight: source.warps.reduce((sum, warp) => sum + warp.amount, 0),
      inverse:
        grid && !regional && source.weight > 0 && source.warps.length
          ? inversePoseField(source.warps, grid.fieldWidth, grid.fieldHeight)
          : undefined,
    }))
    .filter((source) => source.weight > 0);
  const hasMotion = inputs.some((source) => source.warpWeight > 0);
  const result = output ?? new Uint8ClampedArray(width * height * 4);
  const vector = new Float32Array(3),
    pixel = new Float32Array(4),
    sum = new Float64Array(4),
    sharp = new Float64Array(4),
    reference = new Float32Array(4),
    inner = new Float64Array(4),
    innerReference = new Float32Array(4),
    innerPixel = new Float32Array(4);
  const fieldWidth = grid?.fieldWidth ?? width;
  const fieldHeight = grid?.fieldHeight ?? height;
  const sourceScaleX = sourceWidth / fieldWidth;
  const sourceScaleY = sourceHeight / fieldHeight;
  const soft = new Float64Array(4);
  // RGB samples are multiplied by byte alpha before they reach the mixer.
  const maxPremultiplied = 255 * 255;
  const energy = (r: number, g: number, b: number, a: number) =>
    (r * r + g * g + b * b) / (3 * maxPremultiplied * maxPremultiplied) +
    (a * a) / maxPremultiplied;
  const tuning = mixTuning;
  for (let y = 0; y < height; y += stride)
    for (let x = 0; x < width; x += stride) {
      sum.fill(0);
      sharp.fill(0);
      if (regional) inner.fill(0);
      let total = 0,
        sharpTotal = 0,
        meanEnergy = 0,
        meanConfidence = 0,
        referenceWeight = 0,
        warpedAlpha = 0,
        innerEnergy = 0,
        regionalOpacity = 255;
      const fx = ((x + 0.5) * fieldWidth) / width - 0.5;
      const fy = ((y + 0.5) * fieldHeight) / height - 0.5;
      const sx = (fx + 0.5) * sourceScaleX - 0.5;
      const sy = (fy + 0.5) * sourceScaleY - 0.5;
      for (const {
        image,
        weight,
        warps,
        warpWeight,
        inverse,
        regional: pose,
        reference: isReference,
      } of inputs) {
        let dx = 0,
          dy = 0,
          confidence = 1;
        if (regional && pose) {
          ({ x: dx, y: dy } = pose.outer);
        } else if (inverse || warpWeight) {
          if (inverse) readVector(inverse, fx, fy, vector);
          else solveWarp(warps, warpWeight, fx, fy, vector);
          dx = vector[0];
          dy = vector[1];
          confidence = vector[2];
        }
        const trust = clamp((confidence - 0.08) / 0.62);
        sample(
          image,
          sx - dx * trust * sourceScaleX,
          sy - dy * trust * sourceScaleY,
          pixel,
        );
        warpedAlpha = Math.max(warpedAlpha, pixel[3]);
        const contribution = weight * (0.25 + 0.75 * confidence);
        total += contribution;
        for (let c = 0; c < 4; c++) sum[c] += contribution * pixel[c];
        if (regional && pose && regionalOpacity > 204) {
          regionalOpacity = Math.min(regionalOpacity, pixel[3]);
          if (regionalOpacity > 204) {
            sample(
              image,
              sx - pose.inner.x * sourceScaleX,
              sy - pose.inner.y * sourceScaleY,
              innerPixel,
            );
            regionalOpacity = Math.min(regionalOpacity, innerPixel[3]);
            for (let c = 0; c < 4; c++)
              inner[c] += contribution * innerPixel[c];
            innerEnergy +=
              contribution *
              energy(
                innerPixel[0],
                innerPixel[1],
                innerPixel[2],
                innerPixel[3],
              );
            if (isReference) innerReference.set(innerPixel);
          }
        }
        if (hasMotion) {
          const emphasized = contribution ** 3;
          sharpTotal += emphasized;
          for (let c = 0; c < 4; c++) sharp[c] += emphasized * pixel[c];
          meanEnergy +=
            contribution * energy(pixel[0], pixel[1], pixel[2], pixel[3]);
          meanConfidence += contribution * confidence;
          if (isReference) {
            reference.set(pixel);
            referenceWeight = weight;
          }
        }
      }
      const index = (y * width + x) * 4;
      if (hasMotion) {
        const variance =
          meanEnergy / total -
          energy(sum[0], sum[1], sum[2], sum[3]) / (total * total);
        let interior = 0;
        if (regional && regionalOpacity > 204) {
          const innerVariance =
            innerEnergy / total -
            energy(inner[0], inner[1], inner[2], inner[3]) / (total * total);
          const coherentChange =
            Math.sqrt(
              energy(
                sum[0] - inner[0],
                sum[1] - inner[1],
                sum[2] - inner[2],
                sum[3] - inner[3],
              ),
            ) / total;
          // A coherent new edge is useful even if the outer samples are flat.
          const advantage =
            Math.sqrt(Math.max(0, variance)) -
            1.35 * Math.sqrt(Math.max(0, innerVariance)) +
            0.3 * coherentChange;
          interior =
            clamp(advantage / 0.035) *
            clamp((regionalOpacity / 255 - 0.8) / 0.17);
        }
        const strength =
          clamp((variance - tuning.varianceFloor) / tuning.varianceRange) *
          Math.max(
            grid?.sharpness ?? 0,
            clamp(
              (tuning.confidenceCeiling - meanConfidence / total) /
                tuning.confidenceRange,
            ),
          );
        const normalizer = total / sharpTotal;
        // A held frame uses one already-warped reference where samples
        // visibly disagree. Aligned pixels keep their normal blend.
        const settle =
          (detail?.amount ?? 0) *
          clamp(referenceWeight * 3) *
          clamp((variance - tuning.detailFloor) / tuning.detailRange);
        for (let c = 0; c < 4; c++) {
          const outer =
            sum[c] * (1 - strength) + sharp[c] * normalizer * strength;
          const mixed = outer * (1 - interior) + inner[c] * interior;
          const anchor =
            reference[c] * (1 - interior) + innerReference[c] * interior;
          sum[c] = mixed * (1 - settle) + anchor * total * settle;
        }
      }
      if (grid?.stationarySoftAlpha && warpedAlpha < softAlpha.ceiling * 255) {
        soft.fill(0);
        const sourceIndex = (Math.round(sy) * sourceWidth + Math.round(sx)) * 4;
        let weightSum = 0,
          least = 255,
          most = 0;
        for (const { image, weight } of inputs) {
          if (weight <= 0) continue;
          const alpha = image.data[sourceIndex + 3];
          if (alpha >= softAlpha.ceiling * 255) continue;
          const w =
            weight * clamp((softAlpha.ceiling - alpha / 255) / softAlpha.range);
          least = Math.min(least, alpha);
          most = Math.max(most, alpha);
          weightSum += w;
          soft[3] += alpha * w;
          for (let c = 0; c < 3; c++)
            soft[c] += image.data[sourceIndex + c] * alpha * w;
        }
        if (weightSum && most) {
          const confidence =
            1 -
            clamp(
              ((most - least) / 255 - softAlpha.errorFloor) /
                softAlpha.errorRange,
            );
          const strength =
            confidence *
            clamp(most / (255 * softAlpha.support)) *
            clamp((softAlpha.ceiling - warpedAlpha / 255) / softAlpha.range);
          for (let c = 0; c < 4; c++)
            sum[c] =
              sum[c] * (1 - strength) +
              ((soft[c] * total) / weightSum) * strength;
        }
      }
      if (sum[3] > 0)
        for (let c = 0; c < 3; c++) result[index + c] = sum[c] / sum[3];
      else result.fill(0, index, index + 3);
      result[index + 3] = sum[3] / total;
    }
  return { width, height, data: result };
}

export function interpolate(
  a: Raster,
  b: Raster,
  progress: number,
  flow?: Flow,
  detail = 0,
  output?: Uint8ClampedArray<ArrayBuffer>,
  stride = 1,
): Raster {
  if (progress === 0) return a;
  if (progress === 1) return b;
  if (!flow) {
    const data = output ?? new Uint8ClampedArray(a.data.length);
    for (let y = 0; y < a.height; y += stride)
      for (let x = 0; x < a.width; x += stride) {
        const i = (y * a.width + x) * 4;
        const left = a.data[i + 3] * (1 - progress);
        const right = b.data[i + 3] * progress;
        const alpha = left + right;
        for (let c = 0; c < 3; c++)
          data[i + c] = alpha
            ? (a.data[i + c] * left + b.data[i + c] * right) / alpha
            : 0;
        data[i + 3] = alpha;
      }
    return { width: a.width, height: a.height, data };
  }
  if (flow?.regional)
    return regionalFrame(
      a,
      b,
      progress,
      flow.regional,
      detail,
      output ?? new Uint8ClampedArray(a.data.length),
      stride,
    );
  return compose(
    [
      {
        image: a,
        weight: 1 - progress,
        warps: [{ field: flow.forward, amount: progress }],
      },
      {
        image: b,
        weight: progress,
        warps: [{ field: flow.backward, amount: 1 - progress }],
      },
    ],
    detail > 0 ? { index: progress <= 0.5 ? 0 : 1, amount: detail } : undefined,
    output,
    stride,
  );
}
