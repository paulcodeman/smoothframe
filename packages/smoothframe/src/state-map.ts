import {
  drawRaster,
  emit,
  fallback,
  fetchRaster,
  flowFor,
  selectMatcher,
} from "./engine";
import {
  compose,
  hasAmbiguousInteriorMotion,
  hasStationarySoftAlpha,
  isStationary,
} from "./motion";
import { processingSize, resize, surface, timing } from "./raster";
import { clamp, type Flow, type ImageSource, type Options } from "./types";

export interface StateMapOptions extends Options {
  element: HTMLCanvasElement | HTMLImageElement;
  states: ImageSource[][];
}
type Point = { x: number; y: number };
type Edge = { from: number; to: number };
export async function createStateMap(options: StateMapOptions) {
  const { rows, columns } = {
    rows: options.states.length,
    columns: options.states[0]?.length ?? 0,
  };
  if (
    rows < 2 ||
    columns < 2 ||
    rows * columns > 25 ||
    options.states.some((row) => row.length !== columns)
  )
    throw new RangeError("Expected a rectangular 2D grid of 4–25 images");
  const { element } = options;
  const { fps } = timing(options);
  const abort = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, abort.signal])
    : abort.signal;
  const requested = options.engine ?? "auto";
  const inputs = options.states.flat();
  const first = await fetchRaster(inputs[0], { ...options, signal });
  const maxSide =
    options.quality === "high" ? 208 : options.quality === "low" ? 104 : 152;
  const maxInput = Math.max(first.width, first.height);
  const [w, h] = processingSize(first.width, first.height, {
    ...options,
    resolutionScale: Math.min(options.resolutionScale ?? 1, maxSide / maxInput),
  });
  const motionOptions = {
    ...options,
    signal,
    engine: selectMatcher(requested, w * h),
  };
  const [detailWidth, detailHeight] = processingSize(
    first.width,
    first.height,
    {
      ...options,
      quality: options.quality === "low" ? "low" : "medium",
    },
  );
  const detailImages = [resize(first, detailWidth, detailHeight, options.fit)];
  for (let i = 1; i < inputs.length; i += 3) {
    detailImages.push(
      ...(await Promise.all(
        inputs
          .slice(i, i + 3)
          .map(async (source) =>
            resize(
              await fetchRaster(source, { ...options, signal }),
              detailWidth,
              detailHeight,
              options.fit,
            ),
          ),
      )),
    );
  }
  const images = detailImages.map((image) => resize(image, w, h));
  signal.throwIfAborted();
  const isImage = element instanceof HTMLImageElement;
  const canvas = isImage ? document.createElement("canvas") : element;
  const surfaces = new Map<
    string,
    {
      width: number;
      height: number;
      staging: ReturnType<typeof surface>;
      output: Uint8ClampedArray<ArrayBuffer>;
    }
  >();
  for (const scale of [1, 0.875, 0.75, 0.625]) {
    const width = Math.max(w, Math.round(detailWidth * scale));
    const height = Math.max(h, Math.round(detailHeight * scale));
    const id = `${width}:${height}`;
    if (!surfaces.has(id))
      surfaces.set(id, {
        width,
        height,
        staging: surface(width, height),
        output: new Uint8ClampedArray(width * height * 4),
      });
  }
  const levels = [...surfaces.values()];
  let liveLevel = 0,
    slow = 0,
    fast = 0;
  const frameBudget = 1000 / fps;
  const originalOpacity = element.style.opacity;
  if (isImage) {
    canvas.width = detailWidth;
    canvas.height = detailHeight;
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, { position: "fixed", pointerEvents: "none" });
    document.body.append(canvas);
    element.style.opacity = "0";
  }
  const flows = new Map<
    string,
    { flow: Flow; strength: number; stationarySoftAlpha: boolean }
  >();
  const key = (i: number, j: number) => `${Math.min(i, j)}:${Math.max(i, j)}`;
  const edges = new Map<string, Edge>();
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      const neighbors = [
        x + 1 < columns ? i + 1 : -1,
        y + 1 < rows ? i + columns : -1,
        x + 1 < columns && y + 1 < rows ? i + columns + 1 : -1,
      ];
      for (const j of neighbors)
        if (j >= 0) edges.set(key(i, j), { from: i, to: j });
    }
  let current = { x: 0, y: 0 },
    target = { ...current },
    smoothing = 0;
  let raf = 0,
    last = -Infinity,
    disposed = false,
    inView = true,
    dirty = true;
  const settleDelay = 110;
  let detail = 0,
    reference = -1,
    lastInput = -Infinity,
    idleTimer = 0;
  let prepared = 0,
    cacheHits = 0,
    renders = 0,
    preparationMs = 0;
  let backend = requested === "blend" ? "blend" : motionOptions.engine;
  let unbind: (() => void) | undefined;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const schedule = () => {
    if (!raf && !disposed && inView && !document.hidden)
      raf = requestAnimationFrame(render);
  };
  function render(now: number) {
    raf = 0;
    if (disposed || !inView || document.hidden) return;
    if (now - last < 1000 / fps - 1) {
      schedule();
      return;
    }
    const alpha = reduced.matches ? 1 : smoothing;
    const dx = target.x - current.x,
      dy = target.y - current.y;
    current = {
      x: Math.abs(dx) < 0.003 || !alpha ? target.x : current.x + dx * alpha,
      y: Math.abs(dy) < 0.003 || !alpha ? target.y : current.y + dy * alpha,
    };
    const moving = current.x !== target.x || current.y !== target.y;
    const goal =
      !reduced.matches && !moving && now - lastInput >= settleDelay ? 1 : 0;
    const previousDetail = detail;
    const increment = Math.min(now - last, 32) / (goal ? 140 : 90);
    detail = goal
      ? Math.min(1, detail + increment)
      : Math.max(0, detail - increment);
    if (!dirty && !dx && !dy && previousDetail === detail) return;
    dirty = false;
    last = now;
    if (isImage) {
      const rect = element.getBoundingClientRect();
      Object.assign(canvas.style, {
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
    }
    const px = ((current.x + 1) * (columns - 1)) / 2,
      py = ((current.y + 1) * (rows - 1)) / 2;
    const x = Math.min(columns - 2, Math.floor(px)),
      y = Math.min(rows - 2, Math.floor(py));
    const u = px - x,
      v = py - y,
      i = y * columns + x;
    const triangle =
      u >= v
        ? [
            { i, w: 1 - u },
            { i: i + 1, w: u - v },
            { i: i + columns + 1, w: v },
          ]
        : [
            { i, w: 1 - v },
            { i: i + columns, w: v - u },
            { i: i + columns + 1, w: u },
          ];
    const active = triangle.filter((pose) => pose.w > 0);
    const stationarySoftAlpha = active.every((pose, index) =>
      active
        .slice(index + 1)
        .every((other) => flows.get(key(pose.i, other.i))?.stationarySoftAlpha),
    );
    const sources = triangle.map((source) => {
      const outer = { x: 0, y: 0 },
        inner = { x: 0, y: 0 };
      let aligned = true;
      const warps = active.flatMap((destination) => {
        if (destination.i === source.i) return [];
        const edge = flows.get(key(source.i, destination.i));
        const forward = source.i < destination.i;
        const region = edge?.flow.regional;
        if (region) {
          const weight = forward ? destination.w : -destination.w;
          outer.x += weight * region.outer.x;
          outer.y += weight * region.outer.y;
          inner.x += weight * region.inner.x;
          inner.y += weight * region.inner.y;
        } else aligned = false;
        return edge?.strength
          ? [
              {
                field: forward ? edge.flow.forward : edge.flow.backward,
                amount: destination.w * edge.strength,
              },
            ]
          : [];
      });
      return {
        image: detailImages[source.i],
        weight: source.w,
        warps,
        regional: aligned ? { outer, inner } : undefined,
      };
    });
    if (goal && previousDetail === 0)
      reference = triangle.reduce((a, b) => (a.w >= b.w ? a : b)).i;
    const referenceIndex = triangle.findIndex((pose) => pose.i === reference);
    const vertex = reduced.matches
      ? triangle.reduce((a, b) => (a.w >= b.w ? a : b))
      : triangle.find((state) => state.w === 1);
    const level = levels[vertex || detail === 1 ? 0 : liveLevel];
    const started = performance.now();
    drawRaster(
      vertex
        ? detailImages[vertex.i]
        : compose(
            sources,
            detail && referenceIndex >= 0
              ? { index: referenceIndex, amount: detail }
              : undefined,
            level.output,
            1,
            {
              fieldWidth: w,
              fieldHeight: h,
              stationarySoftAlpha,
              renderWidth: level.width,
              renderHeight: level.height,
              sharpness: 0.65,
            },
          ),
      { canvas },
      level.staging,
    );
    if (!vertex && !goal && now - lastInput < settleDelay) {
      const elapsed = performance.now() - started;
      slow = elapsed > frameBudget * 0.88 ? slow + 1 : 0;
      fast = elapsed < frameBudget * 0.55 ? fast + 1 : 0;
      if (slow >= 3 && liveLevel < levels.length - 1) {
        liveLevel++;
        slow = 0;
      } else if (fast >= 10 && liveLevel > 0) {
        liveLevel--;
        fast = 0;
      }
    }
    renders++;
    if (moving || (!vertex && detail !== goal)) schedule();
  }
  const refresh = () => {
    dirty = true;
    schedule();
  };
  const io =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(([entry]) => {
          inView = entry.isIntersecting;
          refresh();
        })
      : undefined;
  const ro =
    isImage && typeof ResizeObserver === "function"
      ? new ResizeObserver(refresh)
      : undefined;
  io?.observe(element);
  ro?.observe(element);
  document.addEventListener("visibilitychange", refresh);
  if (isImage) window.addEventListener("scroll", refresh, true);
  reduced.addEventListener("change", refresh);
  schedule();
  const ready = (async () => {
    if (backend === "blend") return;
    if (requested === "webgpu")
      fallback("State grids use the CPU triangle renderer", requested, backend);
    const start = performance.now();
    const remaining = [...edges.values()];
    while (remaining.length && !signal.aborted) {
      const center =
        ((target.y + 1) / 2) * (rows - 1) * columns +
        ((target.x + 1) / 2) * (columns - 1);
      remaining.sort(
        (a, b) =>
          Math.abs((a.from + a.to) / 2 - center) -
          Math.abs((b.from + b.to) / 2 - center),
      );
      const edge = remaining.shift()!;
      try {
        const { flow, hit } = await flowFor(
          images[edge.from],
          images[edge.to],
          motionOptions,
        );
        const strength = isStationary(flow)
          ? 0
          : hasAmbiguousInteriorMotion(images[edge.from], images[edge.to], flow)
            ? 0.5
            : 1;
        const stationarySoftAlpha =
          flow.regional?.stationarySoftAlpha ??
          hasStationarySoftAlpha(images[edge.from], images[edge.to]);
        flows.set(key(edge.from, edge.to), {
          flow,
          strength,
          stationarySoftAlpha,
        });
        cacheHits += Number(hit);
        prepared++;
        emit("progress", { prepared, total: edges.size });
        refresh();
      } catch (error) {
        if (!signal.aborted) fallback(error, backend, "blend");
      }
    }
    preparationMs = performance.now() - start;
    if (!prepared) backend = "blend";
    if (!signal.aborted) emit("ready", { backend, ms: preparationMs });
  })();
  function setState(point: Point) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
      throw new TypeError("State coordinates must be finite");
    const next = { x: clamp(point.x, -1, 1), y: clamp(point.y, -1, 1) };
    if (next.x === target.x && next.y === target.y) return;
    target = next;
    lastInput = performance.now();
    clearTimeout(idleTimer);
    idleTimer = window.setTimeout(schedule, settleDelay + 8);
    schedule();
  }
  return {
    canvas,
    ready,
    setState,
    getStats: () => ({
      backend,
      prepared,
      total: backend === "blend" ? 0 : edges.size,
      cacheHits,
      renders,
      preparationMs,
    }),
    bindPointer({
      target: area = window,
      smoothing: inertia = 0.15,
    }: { target?: HTMLElement | Window; smoothing?: number } = {}) {
      unbind?.();
      smoothing = clamp(inertia, 0, 1);
      const pointer = (event: Event) => {
        const { clientX, clientY } = event as PointerEvent;
        const rect =
          area instanceof HTMLElement
            ? area.getBoundingClientRect()
            : { left: 0, top: 0, width: innerWidth, height: innerHeight };
        if (rect.width && rect.height)
          setState({
            x: (2 * (clientX - rect.left)) / rect.width - 1,
            y: (2 * (clientY - rect.top)) / rect.height - 1,
          });
      };
      area.addEventListener("pointermove", pointer);
      area.addEventListener("pointerdown", pointer);
      unbind = () => {
        area.removeEventListener("pointermove", pointer);
        area.removeEventListener("pointerdown", pointer);
      };
      return unbind;
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      abort.abort();
      unbind?.();
      clearTimeout(idleTimer);
      cancelAnimationFrame(raf);
      io?.disconnect();
      ro?.disconnect();
      flows.clear();
      reduced.removeEventListener("change", refresh);
      document.removeEventListener("visibilitychange", refresh);
      if (isImage) {
        window.removeEventListener("scroll", refresh, true);
        canvas.remove();
        element.style.opacity = originalOpacity;
      }
    },
  };
}
