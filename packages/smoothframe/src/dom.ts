import { createAnimation } from "./animation";
import {
  drawRaster,
  emit,
  fallback,
  fetchRaster,
  prepareRasters,
} from "./engine";
import { load, timing } from "./raster";
import type { Options, PreparedTransition, Raster } from "./types";

export interface InitOptions extends Options {
  selector?: string;
  observe?: boolean;
  root?: Document | HTMLElement;
}
const attachments = new Map<
  HTMLElement,
  { refresh(): void; destroy(): void }
>();
let backgroundSheet: HTMLStyleElement | undefined;
let backgroundCount = 0;
const hideBackground = "data-smoothframe-background-active";
const controllers = new Set<{ destroy(): void }>();
const attributes = [
  "src",
  "srcset",
  "sizes",
  "media",
  "type",
  "class",
  "style",
  "data-smooth",
  "data-smooth-background",
  "data-smooth-duration",
  "data-smooth-cache",
  "data-smooth-engine",
  "data-smooth-fps",
  "data-smooth-quality",
];
const cacheNames = [
  "auto",
  "none",
  "memory",
  "persistent",
  "frames",
  "motion-fields",
];
function elementOptions(element: HTMLElement, defaults: Options): Options {
  const d = element.dataset;
  const strategy = d.smoothCache;
  const cache =
    strategy === "true"
      ? "auto"
      : strategy === "false"
        ? "none"
        : cacheNames.includes(strategy ?? "")
          ? (strategy as Options["cache"])
          : defaults.cache;
  return {
    ...defaults,
    cache,
    engine: d.smoothEngine || defaults.engine,
    duration:
      d.smoothDuration || d.smoothBackground
        ? Number(d.smoothDuration || d.smoothBackground)
        : defaults.duration,
    fps: d.smoothFps ? Number(d.smoothFps) : defaults.fps,
    quality: (d.smoothQuality as Options["quality"]) ?? defaults.quality,
  };
}
export function attach(element: HTMLElement, defaults: Options = {}) {
  const existing = attachments.get(element);
  if (existing) return existing;
  const isImage = element instanceof HTMLImageElement;
  const background = !isImage;
  if (background && !element.hasAttribute("data-smooth-background"))
    throw new TypeError("Expected img or data-smooth-background element");
  if (background && backgroundCount++ === 0) {
    backgroundSheet = document.createElement("style");
    backgroundSheet.textContent = `[${hideBackground}] { background-image: none !important }`;
    document.head.append(backgroundSheet);
  }
  const originalOpacity = element.style.opacity;
  const overlay = document.createElement("canvas");
  overlay.setAttribute("aria-hidden", "true");
  Object.assign(overlay.style, {
    position: "fixed",
    pointerEvents: "none",
    display: "none",
  });
  document.body.append(overlay);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let source = "",
    signature = "",
    base: Raster | undefined,
    target: Raster | undefined;
  let transition: PreparedTransition | undefined,
    movie: Awaited<ReturnType<typeof createAnimation>> | undefined;
  let generation = 0,
    raf = 0,
    updateRaf = 0,
    shown = false,
    disposed = false,
    visible = true;
  let abort = new AbortController();
  function layout() {
    const rect = element.getBoundingClientRect();
    const css = getComputedStyle(element);
    const fit = background ? css.backgroundSize : css.objectFit;
    Object.assign(overlay.style, {
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      borderRadius: css.borderRadius,
      objectFit: background
        ? fit === "cover" || fit === "contain"
          ? fit
          : fit === "auto"
            ? "none"
            : "fill"
        : fit,
      objectPosition: background ? css.backgroundPosition : css.objectPosition,
    });
  }
  function show() {
    if (shown) return;
    shown = true;
    layout();
    overlay.style.display = "block";
    if (isImage) element.style.opacity = "0";
    else element.setAttribute(hideBackground, "");
  }
  function hide() {
    if (!shown) return;
    shown = false;
    overlay.style.display = "none";
    if (isImage && element.style.opacity === "0")
      element.style.opacity = originalOpacity;
    if (background) element.removeAttribute(hideBackground);
  }
  function currentSource() {
    if (isImage) return element.currentSrc || element.src;
    if (shown) element.removeAttribute(hideBackground);
    const url = getComputedStyle(element).backgroundImage;
    if (shown) element.setAttribute(hideBackground, "");
    const match = url.match(/^url\((?:"([^"]+)"|'([^']+)'|([^)]*))\)$/);
    return match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
  }
  function draw(image: Raster) {
    if (overlay.width !== image.width) overlay.width = image.width;
    if (overlay.height !== image.height) overlay.height = image.height;
    drawRaster(image, { canvas: overlay });
  }
  function stop() {
    if (raf) emit("transitioncancel", { element });
    abort.abort();
    abort = new AbortController();
    cancelAnimationFrame(raf);
    raf = 0;
    transition?.dispose();
    transition = undefined;
    movie?.destroy();
    movie = undefined;
  }
  async function apply() {
    if (disposed || !element.isConnected) return;
    const next = currentSource();
    const settings = elementOptions(element, defaults);
    const id = `${next}|${settings.duration}|${settings.engine}|${settings.quality}|${settings.cache}|${settings.fps}`;
    if (id === signature) return;
    const previous = source;
    const wasPlaying = !!movie;
    const shouldCapture = shown && !wasPlaying;
    signature = id;
    source = next;
    const token = ++generation;
    stop();
    const signal = abort.signal;
    if (!next) {
      hide();
      base = undefined;
      return;
    }
    try {
      if (shouldCapture) base = await load(overlay, signal);
      else if (target) base = target;
      target = undefined;
      if (signal.aborted || token !== generation) return;
      const { duration, fps } = timing(settings);
      const animated =
        isImage &&
        element.hasAttribute("data-smooth-fps") &&
        /\.(gif|webp|png|apng)(?:[?#]|$)/i.test(next);
      if (animated && !reduce.matches && visible && !document.hidden) {
        try {
          const player = await createAnimation({
            ...settings,
            src: next,
            signal,
          });
          await player.ready;
          if (signal.aborted || token !== generation) {
            player.destroy();
            return;
          }
          if (player.sourceFrames > 1) {
            movie = player;
            player.canvas.setAttribute("aria-hidden", "true");
            player.canvas.style.display = "none";
            const copy = () => {
              if (token !== generation || !movie) return;
              if (visible && !document.hidden && !reduce.matches) {
                if (overlay.width !== player.canvas.width)
                  overlay.width = player.canvas.width;
                if (overlay.height !== player.canvas.height)
                  overlay.height = player.canvas.height;
                const ctx = overlay.getContext("2d");
                ctx?.clearRect(0, 0, overlay.width, overlay.height);
                ctx?.drawImage(player.canvas, 0, 0);
                show();
              } else hide();
              raf = requestAnimationFrame(copy);
            };
            player.play();
            copy();
            return;
          }
          player.destroy();
        } catch (error) {
          if (signal.aborted) return;
          fallback(error, settings.engine ?? "auto", "original");
          if (/\.(gif|apng|webp)(?:[?#]|$)/i.test(next)) {
            hide();
            return;
          }
        }
      }
      const from = base;
      if (
        from &&
        previous &&
        next !== previous &&
        visible &&
        !reduce.matches &&
        duration > 0
      ) {
        draw(from);
        show();
      }
      target = await fetchRaster(next, { ...settings, signal });
      if (signal.aborted || token !== generation) return;
      if (
        !from ||
        previous === next ||
        !visible ||
        document.hidden ||
        reduce.matches ||
        duration === 0
      ) {
        base = target;
        hide();
        return;
      }
      const prepared = await prepareRasters(from, target, {
        ...settings,
        signal,
      });
      if (signal.aborted || token !== generation) {
        prepared.dispose();
        return;
      }
      transition = prepared;
      let start = 0,
        last = -Infinity;
      emit("transitionstart", { element, backend: prepared.backend });
      const paint = (now: number) => {
        if (token !== generation || disposed) return;
        start ||= now;
        const t = (now - start) / duration;
        if (t >= 1 || reduce.matches || document.hidden || !visible) {
          raf = 0;
          base = target;
          hide();
          prepared.dispose();
          transition = undefined;
          emit("transitionend", { element });
          return;
        }
        if (now - last >= 1000 / fps - 1) {
          last = now;
          void prepared.draw({ canvas: overlay }, t).catch((error) => {
            if (token !== generation) return;
            emit("error", { stage: "draw", error, element });
            hide();
            stop();
          });
        }
        raf = requestAnimationFrame(paint);
      };
      raf = requestAnimationFrame(paint);
    } catch (error) {
      if (token === generation && !signal.aborted) {
        hide();
        base = target = undefined;
        fallback(error, settings.engine ?? "auto", "original");
        emit("error", { stage: "source", error, element });
      }
    }
  }
  function refresh() {
    if (disposed || updateRaf) return;
    updateRaf = requestAnimationFrame(() => {
      updateRaf = 0;
      if (shown) layout();
      void apply();
    });
  }
  // Start with the loaded image before observation can see a new currentSrc.
  if (
    isImage &&
    element.complete &&
    element.naturalWidth &&
    !element.hasAttribute("data-smooth-fps")
  ) {
    source = currentSource();
    const initial = source;
    void load(element)
      .then((image) => {
        if (!base && !disposed && source === initial) base = image;
      })
      .catch(() => undefined);
  }
  const observer = new MutationObserver(refresh);
  observer.observe(element, { attributes: true, attributeFilter: attributes });
  if (isImage && element.parentElement?.tagName === "PICTURE")
    observer.observe(element.parentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: attributes,
    });
  const intersection =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          if (movie) {
            if (visible) movie.play();
            else {
              movie.pause();
              hide();
            }
          }
          refresh();
        })
      : undefined;
  const resize =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(refresh)
      : undefined;
  intersection?.observe(element);
  resize?.observe(element);
  const motionChange = () => {
    signature = "";
    refresh();
  };
  const pageVisibility = () => {
    if (movie) {
      if (document.hidden) movie.pause();
      else if (visible) movie.play();
    }
    refresh();
  };
  element.addEventListener("load", refresh);
  window.addEventListener("scroll", refresh, true);
  window.addEventListener("resize", refresh);
  document.addEventListener("visibilitychange", pageVisibility);
  reduce.addEventListener("change", motionChange);
  const controller = {
    refresh,
    destroy() {
      if (disposed) return;
      disposed = true;
      generation++;
      stop();
      hide();
      cancelAnimationFrame(updateRaf);
      observer.disconnect();
      intersection?.disconnect();
      resize?.disconnect();
      element.removeEventListener("load", refresh);
      window.removeEventListener("scroll", refresh, true);
      window.removeEventListener("resize", refresh);
      document.removeEventListener("visibilitychange", pageVisibility);
      reduce.removeEventListener("change", motionChange);
      overlay.remove();
      if (background && --backgroundCount === 0) {
        backgroundSheet?.remove();
        backgroundSheet = undefined;
      }
      base = target = undefined;
      attachments.delete(element);
    },
  };
  attachments.set(element, controller);
  refresh();
  return controller;
}
export function detach(element: HTMLElement) {
  attachments.get(element)?.destroy();
}
export function init(options: InitOptions = {}) {
  const root = options.root ?? document;
  const selector =
    options.selector ??
    "img[data-smooth], img[data-smooth-fps], [data-smooth-background]";
  const tracked = new Map<HTMLElement, ReturnType<typeof attach>>();
  function observeElement(element: HTMLElement) {
    if (tracked.has(element) || attachments.has(element)) return;
    if (
      element instanceof HTMLImageElement ||
      element.hasAttribute("data-smooth-background")
    )
      tracked.set(element, attach(element, options));
  }
  function scan(node: Document | Element) {
    if (node instanceof HTMLElement && node.matches(selector))
      observeElement(node);
    for (const element of node.querySelectorAll<HTMLElement>(selector))
      observeElement(element);
  }
  scan(root);
  const observer =
    options.observe === false
      ? undefined
      : new MutationObserver((records) => {
          for (const [element, controller] of tracked) {
            if (!root.contains(element) || !element.matches(selector)) {
              controller.destroy();
              tracked.delete(element);
            }
          }
          for (const record of records) {
            for (const node of record.addedNodes)
              if (node instanceof Element) scan(node);
            if (
              record.type === "attributes" &&
              record.target instanceof HTMLElement &&
              record.target.matches(selector)
            )
              observeElement(record.target);
          }
        });
  observer?.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: attributes,
  });
  const controller = {
    destroy() {
      observer?.disconnect();
      for (const owned of tracked.values()) owned.destroy();
      tracked.clear();
      controllers.delete(controller);
    },
  };
  controllers.add(controller);
  return controller;
}
export function destroyDOM() {
  for (const controller of controllers) controller.destroy();
  for (const attachment of attachments.values()) attachment.destroy();
}
