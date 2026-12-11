import type { ImageSource, Raster, Quality, Options } from "./types";
import { clamp } from "./types";
export const maxPixels = 16_777_216;
export const maxInputBytes = 33_554_432;
export function validateSize(width: number, height: number) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 8192 ||
    height > 8192 ||
    width * height > maxPixels
  )
    throw new RangeError("Image exceeds SmoothFrame size limits");
}
export function surface(width: number, height: number) {
  if (typeof OffscreenCanvas === "function")
    return new OffscreenCanvas(width, height);
  return Object.assign(document.createElement("canvas"), { width, height });
}
export function context(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  readback = true,
) {
  const ctx = canvas.getContext("2d", { willReadFrequently: readback }) as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error("Canvas 2D is unavailable");
  return ctx;
}
export function pixels(raster: Raster) {
  return new ImageData(
    new Uint8ClampedArray(raster.data),
    raster.width,
    raster.height,
  );
}
export function drawPixels(raster: Raster) {
  return raster instanceof ImageData
    ? raster
    : new ImageData(
        raster.data as Uint8ClampedArray<ArrayBuffer>,
        raster.width,
        raster.height,
      );
}
export async function fetchBlob(src: string, signal?: AbortSignal) {
  const response = await fetch(src, {
    signal,
    mode: "cors",
    credentials: "same-origin",
    cache: "no-cache",
  });
  if (!response.ok) throw new Error(`Image fetch failed (${response.status})`);
  if (Number(response.headers.get("content-length")) > maxInputBytes)
    throw new RangeError("Image exceeds 32 MiB");
  if (!response.body) return response.blob();
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxInputBytes) {
        await reader.cancel();
        throw new RangeError("Image exceeds 32 MiB");
      }
      chunks.push(value as Uint8Array<ArrayBuffer>);
    }
    return new Blob(chunks, {
      type: response.headers.get("content-type")?.split(";")[0] ?? "",
    });
  } finally {
    reader.releaseLock();
  }
}

export async function checkImageHeader(blob: Blob) {
  const bytes = new Uint8Array(await blob.slice(0, 262_144).arrayBuffer());
  if (bytes.length < 10) return;
  const view = new DataView(bytes.buffer);
  const text = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (
    bytes.length >= 24 &&
    bytes[0] === 137 &&
    text(1, 3) === "PNG" &&
    text(12, 4) === "IHDR"
  )
    validateSize(view.getUint32(16), view.getUint32(20));
  if (text(0, 3) === "GIF")
    validateSize(view.getUint16(6, true), view.getUint16(8, true));
  if (bytes.length >= 30 && text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
    const format = text(12, 4);
    if (format === "VP8X") {
      const size = (n: number) =>
        1 + bytes[n] + (bytes[n + 1] << 8) + (bytes[n + 2] << 16);
      validateSize(size(24), size(27));
    }
    if (format === "VP8L" && bytes[20] === 0x2f) {
      const dimensions = view.getUint32(21, true);
      validateSize(
        1 + (dimensions & 0x3fff),
        1 + ((dimensions >> 14) & 0x3fff),
      );
    }
    if (
      format === "VP8 " &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    )
      validateSize(
        view.getUint16(26, true) & 0x3fff,
        view.getUint16(28, true) & 0x3fff,
      );
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < bytes.length && bytes[offset] === 0xff) {
      const marker = bytes[offset + 1];
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xda || marker === 0xd9) break;
      const size = view.getUint16(offset + 2);
      if (size < 2) break;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        validateSize(view.getUint16(offset + 7), view.getUint16(offset + 5));
        break;
      }
      offset += size + 2;
    }
  }
}
export async function load(
  source: ImageSource,
  signal?: AbortSignal,
): Promise<Raster> {
  signal?.throwIfAborted();
  const blob =
    typeof source === "string"
      ? await fetchBlob(source, signal)
      : source instanceof Blob
        ? source
        : undefined;
  if (blob) {
    if (blob.size > maxInputBytes) throw new RangeError("Image exceeds 32 MiB");
    await checkImageHeader(blob);
  }
  const bitmap = blob ? await createImageBitmap(blob) : undefined;
  try {
    signal?.throwIfAborted();
    if (source instanceof ImageData) {
      validateSize(source.width, source.height);
      return {
        width: source.width,
        height: source.height,
        data: new Uint8ClampedArray(source.data),
      };
    }
    const drawable =
      bitmap ?? (source as ImageBitmap | HTMLCanvasElement | HTMLImageElement);
    const width =
      "naturalWidth" in drawable ? drawable.naturalWidth : drawable.width;
    const height =
      "naturalHeight" in drawable ? drawable.naturalHeight : drawable.height;
    validateSize(width, height);
    const ctx = context(surface(width, height));
    ctx.drawImage(drawable, 0, 0);
    return ctx.getImageData(0, 0, width, height);
  } finally {
    bitmap?.close();
  }
}
export function resize(
  image: Raster,
  width: number,
  height: number,
  fit: Options["fit"] = "stretch",
): Raster {
  if (image.width === width && image.height === height) return image;
  const source = surface(image.width, image.height);
  context(source, false).putImageData(drawPixels(image), 0, 0);
  const target = context(surface(width, height));
  const scale = Math.min(width / image.width, height / image.height);
  const w = fit === "contain" ? image.width * scale : width;
  const h = fit === "contain" ? image.height * scale : height;
  target.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
  return target.getImageData(0, 0, width, height);
}
const sizes: Record<Quality, number> = {
  low: 128,
  medium: 256,
  high: 448,
  auto: 224,
};
export function processingSize(
  width: number,
  height: number,
  options: Options,
) {
  const max = sizes[options.quality ?? "auto"] ?? sizes.auto;
  const requested = options.resolutionScale ?? 1;
  if (!Number.isFinite(requested) || requested <= 0)
    throw new RangeError("Resolution scale must be positive");
  const lowMemory = (navigator as Navigator & { deviceMemory?: number })
    .deviceMemory;
  const limit =
    options.quality === "auto" && lowMemory && lowMemory <= 2
      ? Math.min(max, 160)
      : max;
  const scale = Math.min(1, limit / Math.max(width, height), requested);
  return [
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  ] as const;
}
export function timing(options: Options) {
  const duration = options.duration ?? 180,
    fps = options.fps ?? 60;
  if (
    !Number.isFinite(duration) ||
    duration < 0 ||
    !Number.isFinite(fps) ||
    fps <= 0
  )
    throw new RangeError("Invalid duration or FPS");
  return { duration, fps: clamp(fps, 1, 120) };
}
export async function digest(image: Raster) {
  if (!crypto.subtle)
    throw new Error("Content hashes require a secure context");
  const buffer = new Uint8Array(image.data.length + 8);
  const view = new DataView(buffer.buffer);
  view.setUint32(0, image.width);
  view.setUint32(4, image.height);
  buffer.set(image.data, 8);
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", buffer)),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
