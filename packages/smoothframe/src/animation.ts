import { decompressFrame, parseGIF } from "gifuct-js";
import {
  fallback,
  fetchRaster,
  prepareRasters,
  drawRaster,
  emit,
} from "./engine";
import {
  checkImageHeader,
  context,
  fetchBlob,
  maxInputBytes,
  processingSize,
  resize,
  surface,
  timing,
  validateSize,
} from "./raster";
import {
  progressValue,
  type ImageSource,
  type Options,
  type Flow,
  type Raster,
} from "./types";
import { staticBackdrop } from "./sprite-motion";

type Sequence = {
  frames: Raster[];
  delays: number[];
  repeat: number;
  binaryAlpha?: boolean;
};
const maxFrames = 128,
  pixelBudget = 24_000_000;
function bounded(width: number, height: number, count: number) {
  validateSize(width, height);
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > maxFrames ||
    width * height * count > pixelBudget
  )
    throw new RangeError("Animation exceeds the frame budget");
}
export function decodeGIF(data: ArrayBuffer): Sequence {
  const gif = parseGIF(data);
  const { width, height } = gif.lsd;
  if (gif.header.signature !== "GIF") throw new Error("Invalid GIF");
  type ImageFrame = Extract<(typeof gif.frames)[number], { image: unknown }>;
  const frames: ImageFrame[] = [];
  let control: ImageFrame["gce"] | undefined;
  for (const block of gif.frames) {
    if ("gce" in block) control = block.gce;
    // Comment and application extensions can separate the control from its
    // image. The parser can return those blocks as separate records.
    if ("image" in block) {
      frames.push(control ? { ...block, gce: control } : block);
      control = undefined;
    }
    if ("text" in block) control = undefined;
  }
  bounded(width, height, frames.length);
  const canvas = context(surface(width, height));
  const images: Raster[] = [],
    delays: number[] = [];
  const application = gif.frames.find(
    (frame) =>
      "application" in frame &&
      /^(NETSCAPE2.0|ANIMEXTS1.0)$/.test(frame.application.id),
  );
  const blocks =
    application && "application" in application
      ? application.application.blocks
      : [];
  const loops = blocks?.[0] === 1 ? blocks[1] + blocks[2] * 256 : -1;
  const background = gif.gct?.[gif.lsd.backgroundColorIndex];
  const usesTransparency = frames.some(
    (frame) => frame.gce?.extras.transparentColorGiven,
  );
  const clear = (x: number, y: number, w: number, h: number) => {
    canvas.clearRect(x, y, w, h);
    if (background && !usesTransparency) {
      canvas.fillStyle = `rgb(${background.join(",")})`;
      canvas.fillRect(x, y, w, h);
    }
  };
  clear(0, 0, width, height);
  for (const entry of frames) {
    const dim = entry.image.descriptor;
    validateSize(dim.width, dim.height);
    if (
      dim.width * dim.height > pixelBudget ||
      dim.width > width ||
      dim.height > height
    )
      throw new RangeError("Invalid GIF patch size");
    const frame = decompressFrame(entry, gif.gct, true);
    const { left, top, width: w, height: h } = frame.dims;
    const previous =
      frame.disposalType === 3
        ? canvas.getImageData(0, 0, width, height)
        : undefined;
    const patch = surface(w, h);
    context(patch).putImageData(
      new ImageData(new Uint8ClampedArray(frame.patch), w, h),
      0,
      0,
    );
    canvas.drawImage(patch, left, top);
    images.push(canvas.getImageData(0, 0, width, height));
    const nativeDelay = entry.gce?.delay ?? 0;
    delays.push(nativeDelay <= 1 ? 100 : nativeDelay * 10);
    if (frame.disposalType === 2) clear(left, top, w, h);
    if (previous) canvas.putImageData(previous, 0, 0);
  }
  return {
    frames: images,
    delays,
    repeat: loops === 0 ? Infinity : loops + 1,
    binaryAlpha: true,
  };
}
type Decoded = {
  image: CanvasImageSource & {
    displayWidth: number;
    displayHeight: number;
    duration: number | null;
    close(): void;
  };
};
type Decoder = {
  tracks: {
    ready: Promise<void>;
    selectedTrack: { frameCount: number; repetitionCount: number } | null;
  };
  decode(options: { frameIndex: number }): Promise<Decoded>;
  close(): void;
};
async function decodeNative(
  data: ArrayBuffer,
  type: string,
  signal?: AbortSignal,
): Promise<Sequence> {
  const ctor = (
    globalThis as unknown as {
      ImageDecoder?: new (init: { data: ArrayBuffer; type: string }) => Decoder;
    }
  ).ImageDecoder;
  if (!ctor) throw new Error("Animated format requires ImageDecoder");
  const decoder = new ctor({ data, type });
  try {
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    if (!track?.frameCount || track.frameCount > maxFrames)
      throw new RangeError("Invalid animation frame count");
    const frames: Raster[] = [],
      delays: number[] = [];
    for (let frameIndex = 0; frameIndex < track.frameCount; frameIndex++) {
      signal?.throwIfAborted();
      const { image } = await decoder.decode({ frameIndex });
      try {
        const { displayWidth: width, displayHeight: height } = image;
        bounded(width, height, track.frameCount);
        const ctx = context(surface(width, height));
        ctx.drawImage(image, 0, 0);
        frames.push(ctx.getImageData(0, 0, width, height));
        delays.push(Math.max(1, (image.duration ?? 100000) / 1000));
      } finally {
        image.close();
      }
    }
    return {
      frames,
      delays,
      repeat:
        track.repetitionCount === Infinity
          ? Infinity
          : Math.max(1, track.repetitionCount + 1),
    };
  } finally {
    decoder.close();
  }
}
export interface AnimationOptions extends Options {
  src?: string | Blob;
  frames?: ImageSource[];
  durations?: number[];
  sourceFPS?: number;
  targetFPS?: number;
  loop?: boolean;
  element?: HTMLCanvasElement;
  originalElement?: HTMLCanvasElement;
  resizeElement?: boolean;
}
export async function createAnimation(options: AnimationOptions) {
  const sourceFPS = options.sourceFPS ?? 8;
  if (!Number.isFinite(sourceFPS) || sourceFPS <= 0)
    throw new RangeError("Invalid source FPS");
  let sequence: Sequence;
  if (options.frames) {
    if (!options.frames.length || options.frames.length > maxFrames)
      throw new RangeError("Invalid sequence length");
    const frames: Raster[] = [];
    let area = 0;
    for (const input of options.frames) {
      const frame = await fetchRaster(input, options);
      area += frame.width * frame.height;
      if (area > pixelBudget)
        throw new RangeError("Animation exceeds the frame budget");
      frames.push(frame);
    }
    sequence = {
      frames,
      delays: options.durations ?? frames.map(() => 1000 / sourceFPS),
      repeat: Infinity,
    };
  } else if (options.src) {
    const source =
      typeof options.src === "string"
        ? await fetchBlob(options.src, options.signal)
        : options.src;
    if (source.size > maxInputBytes)
      throw new RangeError("Animation exceeds 32 MiB");
    await checkImageHeader(source);
    const data = await source.arrayBuffer();
    const header = new Uint8Array(data, 0, Math.min(data.byteLength, 12));
    if (header[0] === 71 && header[1] === 73 && header[2] === 70)
      sequence = decodeGIF(data);
    else
      sequence = await decodeNative(
        data,
        source.type || (header[0] === 137 ? "image/png" : "image/webp"),
        options.signal,
      );
  } else throw new TypeError("Provide animation src or frames");
  options.signal?.throwIfAborted();
  return makePlayer(sequence, options);
}
export interface SpriteOptions extends Omit<
  AnimationOptions,
  "src" | "frames"
> {
  src: ImageSource;
  columns: number;
  rows: number;
  frames?: number;
}
export async function createSprite(options: SpriteOptions) {
  const { columns, rows, frames = columns * rows } = options;
  if (
    ![columns, rows, frames].every((n) => Number.isInteger(n) && n > 0) ||
    frames > columns * rows
  )
    throw new RangeError("Invalid sprite grid");
  const source = await fetchRaster(options.src, options);
  const width = source.width / columns,
    height = source.height / rows;
  bounded(width, height, frames);
  const canvas = context(surface(source.width, source.height));
  canvas.putImageData(
    new ImageData(
      new Uint8ClampedArray(source.data),
      source.width,
      source.height,
    ),
    0,
    0,
  );
  const images = Array.from({ length: frames }, (_, i) =>
    canvas.getImageData(
      (i % columns) * width,
      Math.floor(i / columns) * height,
      width,
      height,
    ),
  );
  const sourceFPS = options.sourceFPS ?? 8;
  if (!Number.isFinite(sourceFPS) || sourceFPS <= 0)
    throw new RangeError("Invalid sprite source FPS");
  return makePlayer(
    {
      frames: images,
      delays: images.map(() => 1000 / sourceFPS),
      repeat: Infinity,
    },
    options,
  );
}
function makePlayer(
  sequence: Sequence,
  options: Omit<AnimationOptions, "src" | "frames">,
) {
  const { frames, delays, repeat } = sequence;
  if (
    delays.length !== frames.length ||
    delays.some((ms) => !(ms > 0) || !Number.isFinite(ms))
  )
    throw new RangeError("Invalid frame durations");
  const { fps } = timing({ fps: options.targetFPS ?? options.fps });
  const duration = delays.reduce((a, b) => a + b, 0);
  const canvas = options.element ?? document.createElement("canvas");
  const original = options.originalElement;
  if (original === canvas)
    throw new TypeError("Use separate comparison canvases");
  const [width, height] = processingSize(
    frames[0].width,
    frames[0].height,
    options,
  );
  const images = frames.map((image) =>
    resize(image, width, height, options.fit),
  );
  const backdrop =
    sequence.binaryAlpha &&
    images.length >= 4 &&
    options.engine !== "original" &&
    options.engine !== "blend"
      ? staticBackdrop(images[0], images.at(-1)!)
      : undefined;
  if (!options.element || options.resizeElement) {
    canvas.width = width;
    canvas.height = height;
  }
  if (original && options.resizeElement) {
    original.width = width;
    original.height = height;
  }
  const transitions = new Map<
    number,
    Awaited<ReturnType<typeof prepareRasters>>
  >();
  const held = new Map<number, string>();
  const fields = new Map<number, Flow>();
  let fieldBytes = 0;
  const fieldSize = (flow: Flow) =>
    flow.forward.vectors.byteLength + flow.backward.vectors.byteLength;
  function rememberField(index: number, flow: Flow) {
    if (fields.delete(index)) fieldBytes -= fieldSize(flow);
    fieldBytes += fieldSize(flow);
    fields.set(index, flow);
    while (fieldBytes > 8 * 1024 ** 2) {
      const oldest = fields.keys().next().value!;
      fieldBytes -= fieldSize(fields.get(oldest)!);
      fields.delete(oldest);
    }
  }
  const pending = new Map<number, Promise<void>>();
  const abort = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, abort.signal])
    : abort.signal;
  const prefersReduced = matchMedia("(prefers-reduced-motion: reduce)");
  let cycles =
    options.loop === undefined ? repeat : options.loop ? Infinity : 1;
  let time = 0,
    speed = 1,
    raf = 0,
    visible = true,
    playing = false,
    disposed = false,
    last = 0,
    drawn = -Infinity,
    renders = 0;
  let generation = 0;
  let inspect = false;
  let requestedSeek = new AbortController();
  let originalIndex = -1;
  let drawnIndex = -1;
  let gpuWindow = new Set<number>();
  // Used by both canvases so they show the same source frame at each tick.
  const backing = surface(width, height);
  function next(index: number) {
    return (index + 1) % images.length;
  }
  async function prepare(
    index: number,
    priority = 0,
    seekSignal?: AbortSignal,
  ) {
    if (
      options.engine === "original" ||
      images.length < 2 ||
      transitions.has(index) ||
      held.has(index) ||
      signal.aborted
    )
      return;
    let job = pending.get(index);
    if (!job) {
      const nextIndex = next(index);
      const jobSignal = seekSignal
        ? AbortSignal.any([signal, seekSignal])
        : signal;
      job = prepareRasters(
        images[index],
        images[nextIndex],
        {
          ...options,
          signal: jobSignal,
          duration: delays[index],
          fps,
        },
        {
          sized: true,
          lazyGPU: true,
          priority,
          binaryAlpha: sequence.binaryAlpha,
          backdrop,
          loopBoundary: nextIndex === 0,
          flow: fields.get(index),
        },
      )
        .then((transition) => {
          try {
            if (disposed || jobSignal.aborted) return;
            if (transition.holdReason) {
              held.set(index, transition.holdReason);
              return;
            }
            if (transition.motion) rememberField(index, transition.motion);
            transitions.set(index, transition);
            if (transitions.size > 6) {
              const oldest = [...transitions.keys()].find(
                (key) => key !== index && !gpuWindow.has(key),
              )!;
              transitions.get(oldest)?.dispose();
              transitions.delete(oldest);
            }
          } finally {
            if (!transitions.has(index)) transition.dispose();
          }
        })
        .catch((error) => {
          if (!jobSignal.aborted)
            fallback(error, options.engine ?? "auto", "original");
        })
        .finally(() => pending.delete(index));
      pending.set(index, job);
    }
    await job;
  }
  function inspectPosition() {
    if (
      disposed ||
      playing ||
      prefersReduced.matches ||
      options.engine === "original"
    )
      return;
    const { index, mix } = position();
    if (!mix || transitions.has(index) || held.has(index)) return;
    const request = requestedSeek;
    const existing = pending.get(index);
    void (async () => {
      if (existing) await existing;
      if (request.signal.aborted || signal.aborted) return;
      await prepare(index, 3, request.signal);
      if (!request.signal.aborted && !signal.aborted && !playing) render();
    })();
  }
  function position() {
    if (time >= cycles * duration) return { index: images.length - 1, mix: 0 };
    let ms = time % duration,
      index = 0;
    while (ms >= delays[index] && index < images.length - 1)
      ms -= delays[index++];
    return {
      index,
      mix:
        index === images.length - 1 &&
        time + delays[index] - ms >= cycles * duration
          ? 0
          : ms / delays[index],
    };
  }
  function drawOriginal(index: number) {
    if (!original || originalIndex === index) return;
    drawRaster(images[index], { canvas: original }, backing);
    originalIndex = index;
  }
  function render() {
    if (disposed) return;
    const { index, mix } = position();
    const version = ++generation;
    const transition = prefersReduced.matches
      ? undefined
      : transitions.get(index);
    const wanted = prefersReduced.matches
      ? []
      : playing
        ? [index, next(index)]
        : [index];
    for (const previous of gpuWindow)
      if (!wanted.includes(previous)) transitions.get(previous)?.releaseGPU?.();
    gpuWindow = new Set(wanted);
    for (const key of wanted) {
      const candidate = transitions.get(key);
      if (candidate?.warmGPU && candidate.renderer !== "webgpu")
        void candidate.warmGPU().then(() => {
          if (
            key === index &&
            !playing &&
            generation === version &&
            candidate.renderer === "webgpu"
          )
            render();
        });
    }
    drawOriginal(index);
    if (transition && mix > 0) {
      drawnIndex = -1;
      transitions.delete(index);
      transitions.set(index, transition);
      void transition
        .draw({ canvas }, mix, inspect && !playing ? 1 : 0)
        .catch((error) => {
          if (version === generation && !disposed)
            drawRaster(images[index], { canvas }, backing);
          emit("error", { stage: "animation-draw", error });
        });
    } else if (drawnIndex !== index) {
      drawRaster(images[index], { canvas }, backing);
      drawnIndex = index;
    }
    renders++;
    if (!transition && !prefersReduced.matches && playing && pending.size < 2)
      void prepare(index, 2);
    if (playing && pending.size < 2) void prepare(next(index));
  }
  function schedule() {
    if (!raf && playing && visible && !document.hidden && !disposed)
      raf = requestAnimationFrame(tick);
  }
  function tick(now: number) {
    raf = 0;
    if (!playing || !visible || document.hidden || disposed) {
      last = 0;
      return;
    }
    if (last) time += (now - last) * speed;
    last = now;
    if (time >= cycles * duration) playing = false;
    if (!playing || now - drawn >= 1000 / fps - 1) {
      render();
      drawn = now;
    } else if (original) drawOriginal(position().index);
    schedule();
  }
  const refresh = () => {
    last = 0;
    schedule();
  };
  const observer =
    options.element && typeof IntersectionObserver === "function"
      ? new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          refresh();
        })
      : undefined;
  observer?.observe(canvas);
  document.addEventListener("visibilitychange", refresh);
  prefersReduced.addEventListener("change", render);
  render();
  const ready = (async () => {
    for (let i = 0; i < Math.min(12, images.length) && !signal.aborted; i++)
      await prepare(i);
    render();
  })();
  function pause() {
    playing = false;
    last = 0;
    cancelAnimationFrame(raf);
    raf = 0;
    inspect = true;
    render();
    inspectPosition();
  }
  function seek(p: number) {
    time = progressValue(p) * Math.max(0, duration - 0.001);
    requestedSeek.abort();
    requestedSeek = new AbortController();
    inspect = !playing;
    render();
    inspectPosition();
  }
  return {
    canvas,
    ready,
    duration,
    sourceFrames: frames.length,
    get targetFrames() {
      return Math.ceil((duration / 1000) * fps);
    },
    getStats: () => ({
      prepared: fields.size || transitions.size,
      heldTransitions: held.size,
      fallbackReasons: [...new Set(held.values())],
      renders,
      backend: transitions.get(position().index)?.backend ?? "original",
      matcher: transitions.get(position().index)?.matcher,
      renderer: transitions.get(position().index)?.renderer ?? "canvas2d",
    }),
    play() {
      if (disposed) return;
      requestedSeek.abort();
      if (time >= cycles * duration) time = 0;
      playing = true;
      refresh();
    },
    pause,
    seek,
    stop() {
      pause();
      seek(0);
    },
    setPlaybackRate(rate: number) {
      if (!Number.isFinite(rate) || rate <= 0 || rate > 16)
        throw new RangeError("Playback rate must be in (0, 16]");
      speed = rate;
    },
    setLoop(enabled: boolean) {
      cycles = enabled ? Infinity : 1;
      time %= duration;
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      abort.abort();
      pause();
      observer?.disconnect();
      document.removeEventListener("visibilitychange", refresh);
      prefersReduced.removeEventListener("change", render);
      for (const transition of transitions.values()) transition.dispose();
      transitions.clear();
      held.clear();
      fields.clear();
      gpuWindow.clear();
    },
  };
}
