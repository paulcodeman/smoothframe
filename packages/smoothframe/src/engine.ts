import { cache, cacheEpoch, save, saved } from "./cache";
import { gpuDevice, gpuRenderer } from "./gpu";
import { compute } from "./jobs";
import { estimateFlow } from "./motion";
import { wasmMatcher, wasmSupported } from "./wasm";
import { interpolate } from "./motion";
import {
  context,
  digest,
  load,
  pixels,
  processingSize,
  resize,
  surface,
  timing,
} from "./raster";
import {
  progressValue,
  type DrawTarget,
  type Flow,
  type ImageSource,
  type InterpolationEngine,
  type Options,
  type PreparedTransition,
  type Raster,
} from "./types";

export const events = new EventTarget();
export function emit(name: string, detail: object = {}) {
  events.dispatchEvent(new CustomEvent(name, { detail }));
}
const engines = new Map<string, InterpolationEngine>();
const decoding = new Map<string, Promise<Raster>>();
const inFlight = new Map<string, Promise<Flow>>();
let preferredMatcher: "wasm" | "motion" | undefined;
function autoMatcher() {
  if (preferredMatcher) return preferredMatcher;
  preferredMatcher = "motion";
  if (!wasmSupported()) return preferredMatcher;
  const width = 32,
    height = 32;
  const a = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const b = { width, height, data: new Uint8ClampedArray(a.data.length) };
  for (let i = 0; i < a.data.length; i++)
    a.data[i] = (i * 29 + Math.floor(i / 41) * 59) % 256;
  b.data.set(a.data.subarray(0, a.data.length - 12), 12);
  try {
    estimateFlow(a, b, 10, wasmMatcher);
    estimateFlow(a, b, 10);
    const start = performance.now();
    estimateFlow(a, b, 10, wasmMatcher);
    const middle = performance.now();
    estimateFlow(a, b, 10);
    if (middle - start < 0.9 * (performance.now() - middle))
      preferredMatcher = "wasm";
  } catch {
    /* JavaScript remains available */
  }
  return preferredMatcher;
}
const stats = {
  transitions: 0,
  fallbacks: 0,
  workerJobs: 0,
  backend: "original",
};
export function fallback(reason: unknown, from: string, to: string) {
  stats.fallbacks++;
  emit("fallback", { reason: String(reason), from, to });
}
export function fetchRaster(input: ImageSource, options: Options = {}) {
  if (
    typeof input !== "string" ||
    options.cache === false ||
    options.cache === "none" ||
    options.signal
  )
    return load(input, options.signal);
  let pending = decoding.get(input);
  if (!pending) {
    pending = load(input).finally(() => decoding.delete(input));
    if (decoding.size < 16) decoding.set(input, pending);
  }
  return pending;
}
export async function flowFor(
  from: Raster,
  to: Raster,
  options: Options,
  priority = 0,
) {
  const step =
    options.quality === "high" ? 7 : options.quality === "low" ? 11 : 9;
  const strategy = options.cache ?? "memory";
  const persistent = ["auto", "persistent", "motion-fields", "frames"].includes(
    String(strategy),
  );
  const allow = strategy !== false && strategy !== "none";
  const version = cacheEpoch();
  let hashes: [string, string] | undefined;
  if (allow) {
    try {
      hashes = await Promise.all([digest(from), digest(to)]);
    } catch (error) {
      emit("error", { stage: "hash", error });
    }
  }
  options.signal?.throwIfAborted();
  const reversed = !!hashes && hashes[0] > hashes[1];
  const ordered = reversed ? [to, from] : [from, to];
  const key = hashes && `patch-rgba-v7:${step}:${[...hashes].sort().join(":")}`;
  const cached = key ? await saved(key, persistent) : undefined;
  const orient = (flow: Flow): Flow => {
    if (!reversed) return flow;
    const reverse = ({ x, y }: { x: number; y: number }) => ({ x: -x, y: -y });
    const regional = flow.regional
      ? {
          outer: reverse(flow.regional.outer),
          inner: reverse(flow.regional.inner),
        }
      : undefined;
    return { forward: flow.backward, backward: flow.forward, regional };
  };
  if (cached) {
    emit("cachehit", { key });
    return { flow: orient(cached), hit: true };
  }
  if (key) emit("cachemiss", { key });
  const pendingKey = key && `${version}:${key}:${persistent}`;
  let pending =
    pendingKey && !options.signal ? inFlight.get(pendingKey) : undefined;
  if (!pending) {
    stats.workerJobs++;
    pending = compute(
      {
        from: ordered[0],
        to: ordered[1],
        step,
        wasm: options.engine === "wasm",
      },
      options.signal,
      priority,
    ).then(async (flow) => {
      if (key) await save(key, flow, persistent, version);
      return flow;
    });
    if (pendingKey && !options.signal) {
      inFlight.set(pendingKey, pending);
      void pending
        .finally(() => inFlight.delete(pendingKey))
        .catch(() => undefined);
    }
  }
  return { flow: orient(await pending), hit: false };
}
export function drawRaster(
  frame: Raster,
  target: DrawTarget,
  backing?: HTMLCanvasElement | OffscreenCanvas,
) {
  const {
    x = 0,
    y = 0,
    width = target.canvas.width,
    height = target.canvas.height,
  } = target;
  const ctx = context(target.canvas);
  if (
    width === frame.width &&
    height === frame.height &&
    Number.isInteger(x) &&
    Number.isInteger(y)
  ) {
    ctx.putImageData(pixels(frame), x, y);
    return;
  }
  const staging =
    backing?.width === frame.width && backing.height === frame.height
      ? backing
      : surface(frame.width, frame.height);
  context(staging).putImageData(pixels(frame), 0, 0);
  ctx.clearRect(x, y, width, height);
  ctx.drawImage(staging, x, y, width, height);
}
export function rasterPair(from: Raster, to: Raster, options: Options) {
  const [width, height] = processingSize(
    Math.max(from.width, to.width),
    Math.max(from.height, to.height),
    options,
  );
  return [resize(from, width, height), resize(to, width, height)] as const;
}
export async function prepareRasters(
  from: Raster,
  to: Raster,
  options: Options = {},
): Promise<PreparedTransition> {
  const started = performance.now();
  const { fps, duration } = timing(options);
  const selected = options.engine ?? "auto";
  const plugin = engines.get(selected);
  if (plugin) {
    let a: ImageBitmap | undefined, b: ImageBitmap | undefined;
    try {
      if (!(await plugin.isSupported())) throw new Error("Engine unavailable");
      await plugin.initialize();
      a = await createImageBitmap(pixels(from));
      b = await createImageBitmap(pixels(to));
      const transition = await plugin.prepare(a, b, options);
      options.signal?.throwIfAborted();
      return transition;
    } catch (error) {
      options.signal?.throwIfAborted();
      fallback(error, selected, "auto");
      return prepareRasters(from, to, { ...options, engine: "auto" });
    } finally {
      a?.close();
      b?.close();
    }
  }
  if (!["auto", "motion", "wasm", "webgpu", "blend"].includes(selected))
    throw new TypeError(`Unknown engine: ${selected}`);
  const [a, b] = rasterPair(from, to, options);
  const { width, height } = a;
  let flow: Flow | undefined,
    hit = false;
  let backend = "blend";
  emit("processing", { width, height, engine: selected });
  if (selected !== "blend") {
    try {
      const matcher =
        selected === "auto" || selected === "webgpu"
          ? autoMatcher()
          : selected === "wasm" && wasmSupported()
            ? "wasm"
            : "motion";
      ({ flow, hit } = await flowFor(a, b, { ...options, engine: matcher }, 1));
      backend = matcher;
    } catch (error) {
      options.signal?.throwIfAborted();
      fallback(error, selected, "blend");
    }
  }
  let gpu: Awaited<ReturnType<typeof gpuRenderer>>;
  if (
    flow &&
    (selected === "webgpu" || (selected === "auto" && width * height >= 16_384))
  ) {
    try {
      gpu = await gpuRenderer(a, b, flow);
      if (gpu) backend = "webgpu";
      else if (selected === "webgpu")
        fallback("WebGPU unavailable or busy", selected, backend);
    } catch (error) {
      fallback(error, selected, backend);
    }
  }
  if (options.signal?.aborted) {
    gpu?.dispose();
    options.signal.throwIfAborted();
  }
  const staging = surface(width, height);
  let blendSources: Array<HTMLCanvasElement | OffscreenCanvas> | undefined;
  const drawBlend = (target: DrawTarget, p: number) => {
    blendSources ??= [a, b].map((image) => {
      const source = surface(width, height);
      context(source).putImageData(pixels(image), 0, 0);
      return source;
    });
    const ctx = target.canvas.getContext("2d") as
      CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error("Canvas 2D is unavailable");
    const {
      x = 0,
      y = 0,
      width: w = target.canvas.width,
      height: h = target.canvas.height,
    } = target;
    ctx.save();
    try {
      ctx.clearRect(x, y, w, h);
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 1 - p;
      ctx.drawImage(blendSources[0], x, y, w, h);
      ctx.globalAlpha = p;
      ctx.drawImage(blendSources[1], x, y, w, h);
    } finally {
      ctx.restore();
    }
  };
  const frames = new Map<number, Raster>();
  const framesLimit = Math.min(
    24,
    Math.floor(2_097_152 / (width * height * 4)),
  );
  const get = (value: number, detail = 0) => {
    const p = progressValue(value);
    if (!p) return from;
    if (p === 1) return to;
    if (detail || options.cache !== "frames" || framesLimit < 1)
      return interpolate(a, b, p, flow, detail);
    const count = Math.max(2, Math.ceil((duration * fps) / 1000));
    const key = Math.min(count - 1, Math.max(1, Math.round(p * count)));
    const existing = frames.get(key);
    if (existing) {
      frames.delete(key);
      frames.set(key, existing);
      return existing;
    }
    const next = interpolate(a, b, key / count, flow);
    frames.set(key, next);
    if (frames.size > framesLimit) frames.delete(frames.keys().next().value!);
    return next;
  };
  let disposed = false;
  const check = () => {
    if (disposed) throw new Error("Transition disposed");
  };
  stats.transitions++;
  stats.backend = backend;
  emit("ready", {
    width,
    height,
    backend,
    cacheHit: hit,
    ms: performance.now() - started,
  });
  return {
    get backend() {
      return backend;
    },
    cacheHit: hit,
    width,
    height,
    motion: flow,
    async getFrame(p, detail = 0) {
      check();
      return pixels(get(p, progressValue(detail)));
    },
    renderGPU(p, detail = 0) {
      check();
      p = progressValue(p);
      detail = progressValue(detail);
      if (!gpu) return;
      try {
        return gpu.render(p, detail);
      } catch (error) {
        gpu.dispose();
        gpu = undefined;
        backend = stats.backend = "motion";
        fallback(error, "webgpu", backend);
      }
    },
    async draw(target, p, detail = 0) {
      check();
      p = progressValue(p);
      detail = progressValue(detail);
      if (gpu && p > 0 && p < 1) {
        try {
          gpu.draw(target, p, detail);
          return;
        } catch (error) {
          gpu.dispose();
          gpu = undefined;
          backend = stats.backend = "motion";
          fallback(error, "webgpu", backend);
        }
      }
      if (!flow && p > 0 && p < 1) {
        drawBlend(target, p);
        return;
      }
      drawRaster(get(p, detail), target, staging);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      gpu?.dispose();
      frames.clear();
      blendSources = undefined;
      staging.width = staging.height = 1;
    },
  };
}
export async function prepareTransition(
  options: Options & { from: ImageSource; to: ImageSource },
) {
  const [from, to] = await Promise.all([
    fetchRaster(options.from, options),
    fetchRaster(options.to, options),
  ]);
  return prepareRasters(from, to, options);
}
export async function preload(images: ImageSource[], options: Options = {}) {
  if (images.length > 128)
    throw new RangeError("Preload accepts at most 128 images");
  const results: Raster[] = [];
  for (const image of images) results.push(await fetchRaster(image, options));
  return results;
}
export function registerEngine(engine: InterpolationEngine) {
  if (
    !engine.name ||
    engines.has(engine.name) ||
    ["auto", "motion", "wasm", "webgpu", "blend"].includes(engine.name)
  )
    throw new Error("Engine name is reserved or registered");
  engines.set(engine.name, engine);
  return () => {
    if (engines.delete(engine.name)) engine.dispose();
  };
}
export function disposeEngines() {
  for (const engine of engines.values()) engine.dispose();
  engines.clear();
}
export async function getCapabilities() {
  const gpu = !!(await gpuDevice());
  return {
    webgpu: gpu,
    wasm: wasmSupported(),
    worker: typeof Worker === "function",
    offscreenCanvas: typeof OffscreenCanvas === "function",
    imageDecoder: "ImageDecoder" in globalThis,
    indexedDB: typeof indexedDB !== "undefined",
    intersectionObserver: typeof IntersectionObserver === "function",
  };
}
export async function getStats() {
  return { ...stats, cache: await cache.stats() };
}
