import type { Raster } from "./types";

const rgbDifference = (a: Raster, b: Raster, i: number) =>
  Math.abs(a.data[i] - b.data[i]) +
  Math.abs(a.data[i + 1] - b.data[i + 1]) +
  Math.abs(a.data[i + 2] - b.data[i + 2]);

export function staticBackdrop(first: Raster, last: Raster) {
  let changed = 0;
  for (let i = 0; i < first.data.length; i += 4) {
    if (first.data[i + 3] !== 255 || last.data[i + 3] !== 255) return;
    if (
      rgbDifference(first, last, i) > 48 &&
      ++changed > first.width * first.height * 0.002
    )
      return;
  }
  return first;
}

export function backdropSubject(frame: Raster, backdrop: Raster) {
  const { width, height } = frame;
  const length = width * height;
  const mask = new Uint8Array(length);
  let changed = 0;
  for (let i = 0; i < length; i++) {
    if (frame.data[i * 4 + 3] !== 255) return;
    if (rgbDifference(frame, backdrop, i * 4) >= 85) {
      mask[i] = 1;
      changed++;
    }
  }
  if (changed < 40 || changed > length * 0.08) return;
  const queue = new Int32Array(changed);
  let largest: Int32Array | undefined;
  for (let i = 0; i < length; i++) {
    if (!mask[i]) continue;
    let tail = 1;
    queue[0] = i;
    mask[i] = 0;
    for (let head = 0; head < tail; head++) {
      const at = queue[head],
        x = at % width,
        y = Math.floor(at / width);
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const next = v * width + u;
          if (!mask[next]) continue;
          mask[next] = 0;
          queue[tail++] = next;
        }
    }
    if (tail >= 40 && tail > (largest?.length ?? 0))
      largest = queue.slice(0, tail);
  }
  if (!largest || largest.length < changed * 0.35) return;
  const cutout = new Uint8ClampedArray(length * 4);
  const rest = new Uint8ClampedArray(frame.data);
  for (const at of largest) {
    const x = at % width,
      y = Math.floor(at / width);
    for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++)
      for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
        const i = (v * width + u) * 4;
        if (rgbDifference(frame, backdrop, i) < 18) continue;
        cutout.set(frame.data.subarray(i, i + 4), i);
        rest.set(backdrop.data.subarray(i, i + 4), i);
      }
  }
  return {
    cutout: { width, height, data: cutout },
    rest: { width, height, data: rest },
  };
}

function foreground(image: Raster) {
  let left = image.width,
    top = image.height,
    right = 0,
    bottom = 0,
    count = 0;
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3] < 128) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      count++;
    }
  return {
    left,
    top,
    right,
    bottom,
    count,
    width: right - left + 1,
    height: bottom - top + 1,
  };
}

function visibleForeground(
  image: Raster,
  bounds: ReturnType<typeof foreground>,
  shiftX: number,
  shiftY: number,
) {
  if (
    bounds.left + shiftX >= 0 &&
    bounds.right + shiftX < image.width &&
    bounds.top + shiftY >= 0 &&
    bounds.bottom + shiftY < image.height
  )
    return bounds.count;
  let count = 0;
  for (
    let y = Math.max(bounds.top, -shiftY);
    y <= Math.min(bounds.bottom, image.height - 1 - shiftY);
    y++
  )
    for (
      let x = Math.max(bounds.left, -shiftX);
      x <= Math.min(bounds.right, image.width - 1 - shiftX);
      x++
    )
      if (image.data[(y * image.width + x) * 4 + 3] >= 128) count++;
  return count;
}

export function spriteTranslation(
  from: Raster,
  to: Raster,
  allowClipping = false,
) {
  const a = foreground(from),
    b = foreground(to);
  const side = Math.max(a.width, a.height, b.width, b.height);
  if (
    side > 112 ||
    Math.min(a.count, b.count) < 24 ||
    Math.max(a.count, b.count) > from.width * from.height * 0.4
  )
    return;
  const axis = (
    startA: number,
    endA: number,
    startB: number,
    endB: number,
    size: number,
  ) =>
    allowClipping && (startA === 0 || startB === 0)
      ? endB - endA
      : allowClipping && (endA === size - 1 || endB === size - 1)
        ? startB - startA
        : Math.round((startB + endB - startA - endA) / 2);
  const cx = axis(a.left, a.right, b.left, b.right, from.width);
  const cy = axis(a.top, a.bottom, b.top, b.bottom, from.height);
  if (Math.hypot(cx, cy) < Math.max(3, side * 0.24)) return;
  const radius = Math.max(2, Math.min(5, Math.round(side / 17)));
  let best: { x: number; y: number; score: number } | undefined;
  for (let dy = cy - radius; dy <= cy + radius; dy++)
    for (let dx = cx - radius; dx <= cx + radius; dx++) {
      let overlap = 0,
        difference = 0;
      for (
        let y = Math.max(a.top, b.top - dy);
        y <= Math.min(a.bottom, b.bottom - dy);
        y++
      )
        for (
          let x = Math.max(a.left, b.left - dx);
          x <= Math.min(a.right, b.right - dx);
          x++
        ) {
          const i = (y * from.width + x) * 4;
          const j = ((y + dy) * to.width + x + dx) * 4;
          if (from.data[i + 3] < 128 || to.data[j + 3] < 128) continue;
          overlap++;
          for (let c = 0; c < 3; c++)
            difference += Math.abs(from.data[i + c] - to.data[j + c]);
        }
      if (overlap < Math.min(a.count, b.count) * 0.65) continue;
      // A sprite crossing the canvas edge can only match its visible part.
      const total = allowClipping
        ? visibleForeground(from, a, dx, dy) +
          visibleForeground(to, b, -dx, -dy)
        : a.count + b.count;
      const agreement = overlap / (total - overlap);
      const colorError = difference / (overlap * 765);
      if (agreement < 0.75 || !(colorError <= (agreement < 0.82 ? 0.21 : 0.23)))
        continue;
      const score =
        agreement - colorError * 0.3 - 0.002 * Math.hypot(dx - cx, dy - cy);
      if (!best || score > best.score) best = { x: dx, y: dy, score };
    }
  if (!best) return;
  return {
    x: best.x,
    y: best.y,
    useStart: allowClipping
      ? a.count > b.count * 1.35
        ? true
        : b.count > a.count * 1.35
          ? false
          : undefined
      : undefined,
    wraps:
      Math.abs(best.x) >=
        Math.max(from.width * 0.5, 2.5 * Math.max(a.width, b.width)) ||
      Math.abs(best.y) >=
        Math.max(from.height * 0.5, 2.5 * Math.max(a.height, b.height)),
  };
}
