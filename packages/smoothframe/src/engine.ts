import { cache, cacheEpoch, save, saved } from "./cache";
import { gpuDevice, gpuRenderer } from "./gpu";
import { compute } from "./jobs";
import { interpolate, isStationary, sequenceHoldReason } from "./motion";
import { backdropSubject, spriteTranslation } from "./sprite-motion";
import { wasmSupported } from "./wasm";
import {
  context,
  digest,
  drawPixels,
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
export function selectMatcher(engine: string, area: number) {
  const automatic = engine === "auto" || engine === "webgpu";
  return (engine === "wasm" || (automatic && area >= 16_384)) && wasmSupported()
    ? "wasm"
    : "motion";
}
const hashesByRaster = new WeakMap<Raster, Promise<string>>();
function rasterHash(image: Raster) {
  let hash = hashesByRaster.get(image);
  if (!hash) {
    hash = digest(image);
    hashesByRaster.set(image, hash);
    void hash.catch(() => hashesByRaster.delete(image));
  }
  return hash;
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
  const allow = strategy !== false && strategy !== "none";
  const persistent = allow && strategy !== "memory" && strategy !== true;
  const version = cacheEpoch();
  const started = performance.now();
  let hashes: [string, string] | undefined;
  if (allow) {
    try {
      hashes = await Promise.all([rasterHash(from), rasterHash(to)]);
    } catch (error) {
      emit("error", { stage: "hash", error });
    }
  }
  options.signal?.throwIfAborted();
  const reversed = !!hashes && hashes[0] > hashes[1];
  const ordered = reversed ? [to, from] : [from, to];
  const key = hashes && `patch-rgba-v8:${step}:${[...hashes].sort().join(":")}`;
  const cached = key ? await saved(key, persistent) : undefined;
  const orient = (flow: Flow): Flow => {
    if (!reversed) return flow;
    const reverse = ({ x, y }: { x: number; y: number }) => ({ x: -x, y: -y });
    const regional = flow.regional
      ? {
          ...flow.regional,
          outer: reverse(flow.regional.outer),
          inner: reverse(flow.regional.inner),
        }
      : undefined;
    return { forward: flow.backward, backward: flow.forward, regional };
  };
  options.signal?.throwIfAborted();
  if (cached) {
    emit("cachehit", {
      key,
      source: cached.source,
      ms: performance.now() - started,
    });
    return { flow: orient(cached.flow), hit: true, source: cached.source };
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
    ).then((flow) => {
      if (key) save(key, flow, persistent, version);
      return flow;
    });
    if (pendingKey && !options.signal) {
      inFlight.set(pendingKey, pending);
      void pending
        .finally(() => inFlight.delete(pendingKey))
        .catch(() => undefined);
    }
  }
  const flow = orient(await pending);
  emit("fieldready", {
    ms: performance.now() - started,
    matcher: options.engine,
  });
  return { flow, hit: false, source: undefined };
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
  const ctx = context(target.canvas, false);
  if (
    width === frame.width &&
    height === frame.height &&
    Number.isInteger(x) &&
    Number.isInteger(y)
  ) {
    ctx.putImageData(drawPixels(frame), x, y);
    return;
  }
  const staging =
    backing?.width === frame.width && backing.height === frame.height
      ? backing
      : surface(frame.width, frame.height);
  context(staging, false).putImageData(drawPixels(frame), 0, 0);
  ctx.clearRect(x, y, width, height);
  ctx.drawImage(staging, x, y, width, height);
}
export function rasterPair(from: Raster, to: Raster, options: Options) {
  const [width, height] = processingSize(
    Math.max(from.width, to.width),
    Math.max(from.height, to.height),
    options,
  );
  return [
    resize(from, width, height, options.fit),
    resize(to, width, height, options.fit),
  ] as const;
}
type Preparation = {
  sized?: boolean;
  lazyGPU?: boolean;
  binaryAlpha?: boolean;
  backdrop?: Raster;
  loopBoundary?: boolean;
  priority?: number;
  flow?: Flow;
};
type BuiltinTransition = PreparedTransition & {
  holdReason?: string;
  warmGPU?: () => Promise<void>;
  releaseGPU?: () => void;
};
export async function prepareRasters(
  from: Raster,
  to: Raster,
  options: Options = {},
  preparation: Preparation = {},
): Promise<BuiltinTransition> {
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
      if (options.signal?.aborted) {
        transition.dispose();
        options.signal.throwIfAborted();
      }
      return transition;
    } catch (error) {
      options.signal?.throwIfAborted();
      fallback(error, selected, "auto");
      return prepareRasters(
        from,
        to,
        { ...options, engine: "auto" },
        preparation,
      );
    } finally {
      a?.close();
      b?.close();
    }
  }
  if (!["auto", "motion", "wasm", "webgpu", "blend"].includes(selected))
    throw new TypeError(`Unknown engine: ${selected}`);
  const [a, b] = preparation.sized ? [from, to] : rasterPair(from, to, options);
  const { width, height } = a;
  const endpointA = options.fit === "contain" ? a : from;
  const endpointB = options.fit === "contain" ? b : to;
  let flow = preparation.flow,
    hit = false;
  let source: PreparedTransition["cacheSource"];
  let matcher: "wasm" | "motion" | undefined;
  emit("processing", { width, height, engine: selected });
  let sprite: ReturnType<typeof spriteTranslation>;
  let layers:
    { cutouts: [Raster, Raster]; surroundings: [Raster, Raster] } | undefined;
  if (preparation.binaryAlpha && selected !== "blend" && !flow) {
    if (preparation.backdrop) {
      const start = backdropSubject(a, preparation.backdrop);
      const end = start && backdropSubject(b, preparation.backdrop);
      if (start && end) {
        sprite = spriteTranslation(start.cutout, end.cutout, true);
        if (sprite)
          layers = {
            cutouts: [start.cutout, end.cutout],
            surroundings: [start.rest, end.rest],
          };
      }
    } else sprite = spriteTranslation(a, b);
  }
  if (selected !== "blend" && !sprite) {
    try {
      matcher = selectMatcher(selected, width * height);
      if (!flow)
        ({ flow, hit, source } = await flowFor(
          a,
          b,
          { ...options, engine: matcher },
          preparation.priority ?? 1,
        ));
    } catch (error) {
      options.signal?.throwIfAborted();
      fallback(error, selected, "blend");
      matcher = undefined;
    }
  }
  const holdReason = sprite
    ? preparation.loopBoundary && sprite.wraps
      ? "loop-wrap"
      : undefined
    : preparation.binaryAlpha && selected !== "blend" && !preparation.flow
      ? sequenceHoldReason(a, b, flow)
      : undefined;
  if (holdReason) fallback(holdReason, selected, "original");
  const stationary = flow && isStationary(flow);
  const cpuBackend = holdReason
    ? "original"
    : sprite
      ? "sprite-translation"
      : (matcher ?? "blend");
  let backend = cpuBackend;
  let gpu: Awaited<ReturnType<typeof gpuRenderer>>;
  let gpuWanted = false,
    disposed = false,
    gpuFailed = false;
  let nextGPUAttempt = 0;
  let gpuJob: Promise<void> | undefined;
  const useGPU =
    flow &&
    !holdReason &&
    (selected === "webgpu" ||
      (!stationary && selected === "auto" && width * height >= 16_384));
  const releaseGPU = () => {
    gpuWanted = false;
    gpu?.dispose();
    gpu = undefined;
    backend = cpuBackend;
  };
  const warmGPU = async () => {
    if (
      !useGPU ||
      !flow ||
      gpuFailed ||
      disposed ||
      options.signal?.aborted ||
      performance.now() < nextGPUAttempt
    )
      return;
    gpuWanted = true;
    if (gpu) return;
    const field = flow;
    gpuJob ??= (async () => {
      try {
        const next = await gpuRenderer(a, b, field);
        if (!gpuWanted || disposed || options.signal?.aborted) {
          next?.dispose();
          return;
        }
        gpu = next;
        if (gpu) backend = "webgpu";
        else {
          nextGPUAttempt = performance.now() + 1500;
          if (selected === "webgpu")
            fallback("WebGPU unavailable or busy", selected, backend);
        }
      } catch (error) {
        gpuFailed = true;
        fallback(error, selected, backend);
      }
    })().finally(() => {
      gpuJob = undefined;
    });
    await gpuJob;
  };
  if (!preparation.lazyGPU) await warmGPU();
  if (options.signal?.aborted) {
    gpu?.dispose();
    options.signal.throwIfAborted();
  }
  let staging: ReturnType<typeof surface> | undefined;
  let output: Uint8ClampedArray<ArrayBuffer> | undefined;
  let blendSources: Array<HTMLCanvasElement | OffscreenCanvas> | undefined;
  let cutoutSources: typeof blendSources;
  let shifted: ReturnType<typeof context> | undefined;
  const toCanvases = (images: Raster[]) =>
    images.map((image) => {
      const source = surface(width, height);
      context(source, false).putImageData(drawPixels(image), 0, 0);
      return source;
    });
  const sourceCanvases = () =>
    (blendSources ??= toCanvases(layers?.surroundings ?? [a, b]));
  const shiftSprite = (p: number, readback: boolean) => {
    const showStart = sprite!.useStart ?? p < 0.5;
    const distance = showStart ? p : p - 1;
    shifted ??= context(surface(width, height), readback);
    if (layers) {
      const [left, right] = sourceCanvases();
      shifted.drawImage(left, 0, 0);
      shifted.globalAlpha = p;
      shifted.drawImage(right, 0, 0);
      shifted.globalAlpha = 1;
    } else shifted.clearRect(0, 0, width, height);
    const sources = layers
      ? (cutoutSources ??= toCanvases(layers.cutouts))
      : sourceCanvases();
    shifted.drawImage(
      sources[showStart ? 0 : 1],
      sprite!.x * distance,
      sprite!.y * distance,
    );
    return shifted;
  };
  const drawBlend = (target: DrawTarget, p: number) => {
    const sources = sourceCanvases();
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
      ctx.drawImage(sources[0], x, y, w, h);
      ctx.globalAlpha = p;
      ctx.drawImage(sources[1], x, y, w, h);
    } finally {
      ctx.restore();
    }
  };
  const frames = new Map<number, Raster>();
  const framesLimit = Math.min(
    24,
    Math.floor(2_097_152 / (width * height * 4)),
  );
  const get = (value: number, detail = 0, reuse = false) => {
    const p = progressValue(value);
    if (p === 1) return endpointB;
    if (!p || holdReason) return endpointA;
    if (detail || options.cache !== "frames" || framesLimit < 1)
      return interpolate(
        a,
        b,
        p,
        stationary ? undefined : flow,
        detail,
        reuse
          ? (output ??= new Uint8ClampedArray(width * height * 4))
          : undefined,
      );
    const count = Math.max(2, Math.ceil((duration * fps) / 1000));
    const key = Math.min(count - 1, Math.max(1, Math.round(p * count)));
    const existing = frames.get(key);
    if (existing) {
      frames.delete(key);
      frames.set(key, existing);
      return existing;
    }
    const next = interpolate(a, b, key / count, stationary ? undefined : flow);
    frames.set(key, next);
    if (frames.size > framesLimit) frames.delete(frames.keys().next().value!);
    return next;
  };
  const check = () => {
    if (disposed) throw new Error("Transition disposed");
  };
  stats.transitions++;
  stats.backend = backend;
  emit("ready", {
    width,
    height,
    backend,
    matcher,
    renderer: backend === "webgpu" ? "webgpu" : "canvas2d",
    cacheHit: hit,
    cacheSource: source,
    ms: performance.now() - started,
  });
  return {
    get backend() {
      return backend;
    },
    get renderer() {
      return gpu ? "webgpu" : "canvas2d";
    },
    matcher,
    holdReason,
    warmGPU: useGPU ? warmGPU : undefined,
    releaseGPU: useGPU ? releaseGPU : undefined,
    cacheHit: hit,
    cacheSource: source,
    width,
    height,
    motion: flow,
    async getFrame(p, detail = 0) {
      check();
      p = progressValue(p);
      detail = progressValue(detail);
      if (sprite && !holdReason && p > 0 && p < 1)
        return shiftSprite(p, true).getImageData(0, 0, width, height);
      return pixels(get(p, detail));
    },
    gpuCompleted() {
      return gpu?.completed();
    },
    renderGPU(p, detail = 0) {
      check();
      p = progressValue(p);
      detail = progressValue(detail);
      if (!gpu) return;
      try {
        return gpu.render(p, detail);
      } catch (error) {
        releaseGPU();
        gpuFailed = true;
        fallback(error, "webgpu", backend);
      }
    },
    async draw(target, p, detail = 0) {
      check();
      p = progressValue(p);
      detail = progressValue(detail);
      if (sprite && !holdReason && p > 0 && p < 1) {
        const {
          canvas,
          x = 0,
          y = 0,
          width = canvas.width,
          height = canvas.height,
        } = target;
        const ctx = context(canvas, false);
        ctx.clearRect(x, y, width, height);
        ctx.drawImage(shiftSprite(p, false).canvas, x, y, width, height);
        return;
      }
      if (gpu && p > 0 && p < 1) {
        try {
          gpu.draw(target, p, detail);
          return;
        } catch (error) {
          releaseGPU();
          gpuFailed = true;
          fallback(error, "webgpu", backend);
        }
      }
      if (!holdReason && (!flow || stationary) && p > 0 && p < 1) {
        drawBlend(target, p);
        return;
      }
      const frame = get(p, detail, true);
      if (
        (target.width ?? target.canvas.width) !== frame.width ||
        (target.height ?? target.canvas.height) !== frame.height
      ) {
        if (staging?.width !== frame.width || staging.height !== frame.height)
          staging = surface(frame.width, frame.height);
      }
      drawRaster(frame, target, staging);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      releaseGPU();
      frames.clear();
      blendSources = undefined;
      cutoutSources = undefined;
      shifted = undefined;
      staging = output = undefined;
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
