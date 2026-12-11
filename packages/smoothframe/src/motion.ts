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

function estimate(
  a: Level[],
  b: Level[],
  step: number,
  patchCost: typeof match,
): Field {
  const columns = Math.ceil((a[0].width - 1) / step) + 1,
    rows = Math.ceil((a[0].height - 1) / step) + 1;
  const vectors = new Float32Array(columns * rows * 3);
  const global = register(a, b);
  const rigid = clamp((0.105 - global.score) / 0.07);
  const shiftX = global.x,
    shiftY = global.y;
  const outline = outlineAgreement(a[0], b[0], shiftX, shiftY);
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
  return { columns, rows, step, vectors };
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
  const forward = estimate(a, b, step, patchCost),
    backward = estimate(b, a, step, patchCost);
  const reverse = new Float32Array(3);
  for (const [field, other] of [
    [forward, backward],
    [backward, forward],
  ]) {
    for (let i = 0; i < field.vectors.length; i += 3) {
      const x = ((i / 3) % field.columns) * step,
        y = Math.floor(i / 3 / field.columns) * step;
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
  return { forward, backward };
}

function sample(image: Raster, x: number, y: number, out: Float32Array) {
  out.fill(0);
  const left = Math.floor(x),
    top = Math.floor(y);
  for (let j = top; j <= top + 1; j++)
    for (let i = left; i <= left + 1; i++) {
      if (i < 0 || j < 0 || i >= image.width || j >= image.height) continue;
      const index = (j * image.width + i) * 4;
      const weightedAlpha =
        image.data[index + 3] * (1 - Math.abs(x - i)) * (1 - Math.abs(y - j));
      for (let c = 0; c < 3; c++)
        out[c] += image.data[index + c] * weightedAlpha;
      out[3] += weightedAlpha;
    }
}

export function compose(
  sources: Array<{
    image: Raster;
    weight: number;
    warps: Array<{ field: Field; amount: number }>;
  }>,
  detail?: { index: number; amount: number },
): Raster {
  const { width, height } = sources[0].image;
  const inputs = sources.map((source, index) => ({
    ...source,
    reference: index === detail?.index,
    warpWeight: source.warps.reduce((sum, warp) => sum + warp.amount, 0),
  }));
  const hasMotion = inputs.some((source) => source.warpWeight > 0);
  const result = new Uint8ClampedArray(width * height * 4);
  const vector = new Float32Array(3),
    pixel = new Float32Array(4),
    sum = new Float64Array(4),
    sharp = new Float64Array(4),
    reference = new Float32Array(4);
  // RGB samples are multiplied by byte alpha before they reach the mixer.
  const maxPremultiplied = 255 * 255;
  const energy = (r: number, g: number, b: number, a: number) =>
    (r * r + g * g + b * b) / (3 * maxPremultiplied * maxPremultiplied) +
    (a * a) / maxPremultiplied;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      sum.fill(0);
      sharp.fill(0);
      let total = 0,
        sharpTotal = 0,
        meanEnergy = 0,
        meanConfidence = 0,
        referenceWeight = 0;
      for (const {
        image,
        weight,
        warps,
        warpWeight,
        reference: isReference,
      } of inputs) {
        if (weight <= 0) continue;
        let dx = 0,
          dy = 0,
          confidence = 1;
        for (let pass = 0; pass < 2; pass++) {
          let nextX = 0,
            nextY = 0,
            certainty = 0;
          for (const { field, amount } of warps) {
            readVector(field, x - dx, y - dy, vector);
            nextX += vector[0] * amount;
            nextY += vector[1] * amount;
            certainty += vector[2] * amount;
          }
          confidence = warpWeight ? certainty / warpWeight : 1;
          dx = nextX;
          dy = nextY;
        }
        const trust = clamp((confidence - 0.08) / 0.62);
        sample(image, x - dx * trust, y - dy * trust, pixel);
        const contribution = weight * (0.25 + 0.75 * confidence);
        total += contribution;
        for (let c = 0; c < 4; c++) sum[c] += contribution * pixel[c];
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
        const strength =
          clamp((variance - 0.012) / 0.12) *
          clamp((0.82 - meanConfidence / total) / 0.42);
        const normalizer = total / sharpTotal;
        // A held frame uses one already-warped reference where samples
        // visibly disagree. Aligned pixels keep their normal blend.
        const settle =
          (detail?.amount ?? 0) *
          clamp(referenceWeight * 3) *
          clamp((variance - 0.003) / 0.045);
        for (let c = 0; c < 4; c++) {
          const mixed =
            sum[c] * (1 - strength) + sharp[c] * normalizer * strength;
          sum[c] = mixed * (1 - settle) + reference[c] * total * settle;
        }
      }
      if (sum[3] > 0)
        for (let c = 0; c < 3; c++) result[index + c] = sum[c] / sum[3];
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
): Raster {
  if (progress === 0) return a;
  if (progress === 1) return b;
  return compose(
    [
      {
        image: a,
        weight: 1 - progress,
        warps: flow ? [{ field: flow.forward, amount: progress }] : [],
      },
      {
        image: b,
        weight: progress,
        warps: flow ? [{ field: flow.backward, amount: 1 - progress }] : [],
      },
    ],
    detail > 0 ? { index: progress <= 0.5 ? 0 : 1, amount: detail } : undefined,
  );
}
