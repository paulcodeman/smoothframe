import {
  SmoothFrame,
  type CacheStrategy,
  type Options,
  type PreparedTransition,
  type Quality,
  type Raster,
} from "../../../packages/smoothframe/src/index";
import { compose } from "../../../packages/smoothframe/src/motion";
import { drawRaster } from "../../../packages/smoothframe/src/engine";
import { load, resize } from "../../../packages/smoothframe/src/raster";
import "./style.css";

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const select = (id: string) => get<HTMLSelectElement>(id);
const btn = (id: string) => get<HTMLButtonElement>(id);
const asset = (file: string) => `${import.meta.env.BASE_URL}assets/${file}`;
const paths = Array.from({ length: 3 }, (_, y) =>
  Array.from({ length: 3 }, (_, x) => asset(`look-${y * 3 + x}.png`)),
);
const mascotCanvas = get<HTMLCanvasElement>("mascot-smooth");
const mascotStage = mascotCanvas.parentElement!;
const area = get("pointer-area");
const names: Record<string, string> = {
  motion: "Motion",
  blend: "Blend",
  wasm: "WASM matcher",
  webgpu: "WebGPU",
  original: "Original",
};
const options = (): Options => ({
  engine: select("engine").value,
  quality: select("quality").value as Quality,
  cache: select("strategy").value as CacheStrategy,
  duration: input("duration").valueAsNumber || 220,
  fps: input("fps").valueAsNumber || 60,
  resolutionScale: input("scale").valueAsNumber || 1,
});
function setTheme(theme: string) {
  document.documentElement.dataset.theme = theme;
  const toggle = btn("theme");
  toggle.textContent = theme === "dark" ? "☼" : "☾";
  toggle.setAttribute(
    "aria-label",
    `Switch to ${theme === "dark" ? "light" : "dark"} theme`,
  );
  try {
    localStorage.setItem("sf-theme", theme);
  } catch {
    /* browser storage blocked */
  }
}
try {
  setTheme(localStorage.getItem("sf-theme") ?? "dark");
} catch {
  setTheme("dark");
}
btn("theme").onclick = () =>
  setTheme(
    document.documentElement.dataset.theme === "dark" ? "light" : "dark",
  );
async function copy(button: HTMLButtonElement, code: string) {
  try {
    await navigator.clipboard.writeText(code);
    button.textContent = "Copied";
  } catch {
    const text = Object.assign(document.createElement("textarea"), {
      value: code,
    });
    document.body.append(text);
    text.select();
    button.textContent = document.execCommand("copy")
      ? "Copied"
      : "Copy unavailable";
    text.remove();
  }
  setTimeout(() => {
    button.textContent = "Copy";
  }, 1600);
}
btn("copy-hero").onclick = () =>
  void copy(
    btn("copy-hero"),
    '<img src="mascot.png" data-smooth alt="Mascot">',
  );
void SmoothFrame.getCapabilities().then((capabilities) => {
  select("engine").querySelector<HTMLOptionElement>(
    '[value="webgpu"]',
  )!.disabled = !capabilities.webgpu;
  select("engine").querySelector<HTMLOptionElement>(
    '[value="wasm"]',
  )!.disabled = !capabilities.wasm;
});

let mascot: Awaited<ReturnType<typeof SmoothFrame.createStateMap>> | undefined;
let mascotAbort = new AbortController();
let point = { x: 0, y: 0 };
let previousPose = -1;
let refreshTimer = 0;
const original = get<HTMLImageElement>("mascot-original"),
  preview = get<HTMLImageElement>("mascot-preview");
const initialPrompt = "Move your pointer or drag across the demo";
function state(x: number, y: number) {
  point = { x: Math.min(1, Math.max(-1, x)), y: Math.min(1, Math.max(-1, y)) };
  const px = Math.round(point.x + 1),
    py = Math.round(point.y + 1);
  const pose = py * 3 + px;
  if (pose !== previousPose) {
    previousPose = pose;
    original.src = preview.src = paths[py][px];
  }
  mascot?.setState(point);
}
function pointer(event: PointerEvent) {
  const box = area.getBoundingClientRect();
  state(
    ((event.clientX - box.left) / box.width) * 2 - 1,
    ((event.clientY - box.top) / box.height) * 2 - 1,
  );
}
area.addEventListener("pointermove", pointer);
area.addEventListener("pointerdown", (event) => {
  if (event.pointerType !== "mouse") area.setPointerCapture(event.pointerId);
  pointer(event);
});
area.addEventListener("keydown", (event) => {
  const movement: Record<string, [number, number]> = {
    ArrowUp: [0, -0.18],
    ArrowDown: [0, 0.18],
    ArrowLeft: [-0.18, 0],
    ArrowRight: [0.18, 0],
  };
  if (movement[event.key]) {
    event.preventDefault();
    const [x, y] = movement[event.key];
    state(point.x + x, point.y + y);
  }
});
async function mountMascot() {
  mascotAbort.abort();
  mascotAbort = new AbortController();
  const controller = mascotAbort;
  mascot?.destroy();
  mascot = undefined;
  delete mascotStage.dataset.ready;
  if (!input("enabled").checked) {
    get("algorithm").textContent = "Off";
    get("mascot-status").textContent = "SmoothFrame is off";
    return;
  }
  get("algorithm").textContent = "Preparing…";
  try {
    const next = await SmoothFrame.createStateMap({
      ...options(),
      element: mascotCanvas,
      states: paths,
      signal: controller.signal,
    });
    if (controller.signal.aborted) {
      next.destroy();
      return;
    }
    mascot = next;
    next.setState(point);
    requestAnimationFrame(() => {
      if (mascot === next) mascotStage.dataset.ready = "";
    });
    await next.ready;
    if (mascot === next)
      get("algorithm").textContent = names[next.getStats().backend];
  } catch (error) {
    if (!controller.signal.aborted) {
      get("algorithm").textContent = "Original";
      get("mascot-status").textContent = String(error);
    }
  }
}

const demo = get("examples");
let panel = "gif",
  disposePanel: (() => void) | undefined,
  refreshPanel: (() => void) | undefined,
  demoController = new AbortController();
const animationTitles: Record<string, string> = {
  gif: "GIF interpolation",
  sprite: "Sprite sheet interpolation",
};
const image = (id: string, label: string, src: string) =>
  `<div class="mini-stage"><span>${label}</span><img id="${id}" src="${src}" width="256" height="256" alt="${label} mascot"></div>`;
const canvas = (id: string, label: string) =>
  `<div class="mini-stage"><span>${label}</span><canvas id="${id}" width="224" height="224" aria-label="${label}"></canvas></div>`;
const codeBlock = (parent: HTMLElement, code: string) => {
  const details = document.createElement("details");
  details.className = "code-sample";
  const summary = Object.assign(document.createElement("summary"), {
    textContent: "View source",
  });
  const pre = document.createElement("pre");
  pre.append(
    Object.assign(document.createElement("code"), { textContent: code }),
  );
  const button = Object.assign(document.createElement("button"), {
    type: "button",
    className: "copy",
    textContent: "Copy",
  });
  button.onclick = () => void copy(button, code);
  details.append(summary, pre, button);
  parent.append(details);
};
const esc = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const apiImport = 'import { SmoothFrame } from "smoothframe";';
async function mountPanel() {
  demoController.abort();
  demoController = new AbortController();
  const signal = demoController.signal;
  disposePanel?.();
  disposePanel = undefined;
  refreshPanel = undefined;
  if (panel === "morph") {
    const expressions = ["Neutral", "Happy", "Sad", "Angry", "Surprised"];
    demo.innerHTML = `<div class="card-heading"><div><h3>Image morphing</h3><p>Change an ordinary image source, including while a transition is playing.</p></div></div><div class="demo-grid">${image("plain-img", "Original", paths[1][1])}${image("enhanced-img", "SmoothFrame", paths[1][1])}</div><div class="demo-controls">${expressions.map((name) => `<button data-expression="${name}" class="button">${name}</button>`).join("")}</div>`;
    const enhanced = get<HTMLImageElement>("enhanced-img");
    const attachment = SmoothFrame.attach(enhanced, options());
    for (const control of demo.querySelectorAll<HTMLButtonElement>(
      "[data-expression]",
    ))
      control.onclick = () => {
        const expression = control.dataset.expression!;
        get<HTMLImageElement>("plain-img").src = enhanced.src =
          expression === "Neutral"
            ? paths[1][1]
            : asset(`${expression.toLowerCase()}.png`);
      };
    disposePanel = () => attachment.destroy();
    codeBlock(
      demo,
      `<img id="mascot" src="neutral.png" data-smooth data-smooth-duration="220" alt="Mascot">
<script type="module">
  ${apiImport}
  SmoothFrame.init();
  document.querySelector("#mascot").src = "happy.png";
</script>`,
    );
    return;
  }
  if (panel === "upload") {
    demo.innerHTML = `<div class="card-heading"><div><h3>Custom images</h3><p>Choose two local images or scrub the sample transition.</p></div></div>
      <div class="demo-grid" id="upload-originals">${image("upload-source", "Source", paths[0][0])}${image("upload-target", "Destination", paths[2][2])}${canvas("upload-blend", "Blend")}${canvas("upload-motion", "Selected engine")}</div>
      <div class="demo-controls"><label class="file-label">Source <input type="file" id="file-a" accept="image/*"></label><label class="file-label">Destination <input type="file" id="file-b" accept="image/*"></label></div>
      <div class="demo-controls"><label for="upload-progress">Progress</label><input id="upload-progress" type="range" min="0" max="1" step=".01" value=".5"><output id="upload-value">50%</output></div><p id="demo-info" class="demo-info muted" role="status"></p>`;
    let blend: PreparedTransition | undefined,
      motion: PreparedTransition | undefined;
    let run = new AbortController();
    let detailTimer = 0;
    const urls = new Map<string, string>();
    const draw = (detail: number) => {
      const p = input("upload-progress").valueAsNumber;
      get("upload-value").textContent = `${Math.round(p * 100)}%`;
      void blend?.draw({ canvas: get<HTMLCanvasElement>("upload-blend") }, p);
      void motion?.draw(
        { canvas: get<HTMLCanvasElement>("upload-motion") },
        p,
        detail,
      );
    };
    const prepare = async () => {
      run.abort();
      run = new AbortController();
      const request = AbortSignal.any([signal, run.signal]);
      const fileA = input("file-a").files?.[0],
        fileB = input("file-b").files?.[0];
      const from = fileA ?? paths[0][0],
        to = fileB ?? paths[2][2];
      for (const [id, file] of [
        ["upload-source", fileA],
        ["upload-target", fileB],
      ] as const) {
        const previous = urls.get(id);
        if (previous) URL.revokeObjectURL(previous);
        if (file) {
          const url = URL.createObjectURL(file);
          urls.set(id, url);
          get<HTMLImageElement>(id).src = url;
        } else {
          urls.delete(id);
          get<HTMLImageElement>(id).src =
            id === "upload-source" ? paths[0][0] : paths[2][2];
        }
      }
      get("demo-info").textContent = "Preparing transition…";
      try {
        const settings = { ...options(), cache: false, signal: request };
        const results = await Promise.allSettled([
          SmoothFrame.prepareTransition({
            ...settings,
            from,
            to,
            engine: "blend",
          }),
          SmoothFrame.prepareTransition({
            ...settings,
            from,
            to,
            engine: settings.engine === "blend" ? "motion" : settings.engine,
          }),
        ]);
        if (
          request.aborted ||
          results.some((result) => result.status === "rejected")
        ) {
          for (const item of results)
            if (item.status === "fulfilled") item.value.dispose();
          if (!request.aborted)
            throw (
              results.find(
                (result) => result.status === "rejected",
              ) as PromiseRejectedResult
            ).reason;
          return;
        }
        blend?.dispose();
        motion?.dispose();
        [blend, motion] = results.map(
          (result) =>
            (result as PromiseFulfilledResult<PreparedTransition>).value,
        );
        draw(1);
        get("demo-info").textContent =
          `${names[motion.backend]} · ${motion.width} × ${motion.height} working pixels · uploads stay in memory`;
        void prepareDebugger(from, to);
      } catch (error) {
        if (!request.aborted) get("demo-info").textContent = String(error);
      }
    };
    input("file-a").onchange = input("file-b").onchange = () => void prepare();
    refreshPanel = () => void prepare();
    input("upload-progress").oninput = () => {
      clearTimeout(detailTimer);
      draw(0);
      detailTimer = window.setTimeout(() => draw(1), 110);
    };
    disposePanel = () => {
      clearTimeout(detailTimer);
      run.abort();
      blend?.dispose();
      motion?.dispose();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      void prepareDebugger();
    };
    codeBlock(
      demo,
      `<input id="from" type="file" accept="image/*">
<input id="to" type="file" accept="image/*">
<canvas id="output" width="256" height="256"></canvas>
<script type="module">
  ${apiImport}
  const from = document.querySelector("#from");
  const to = document.querySelector("#to");
  async function render() {
    if (!from.files[0] || !to.files[0]) return;
    const transition = await SmoothFrame.prepareTransition({
      from: from.files[0], to: to.files[0], cache: false
    });
    try { await transition.draw({canvas: document.querySelector("#output")}, 0.5); }
    finally { transition.dispose(); }
  }
  from.onchange = to.onchange = render;
</script>`,
    );
    await prepare();
    return;
  }
  const gif = panel === "gif",
    source = asset(gif ? "mascot.gif" : "mascot-sheet.png");
  demo.innerHTML = `<div class="card-heading"><div><h3>${animationTitles[panel]}</h3><p>${gif ? "Choose an animated GIF to compare its original timing with interpolated playback. Your file stays in this browser." : "Split a PNG atlas into frames and play the same loop at a higher sample rate."}</p></div></div>
    ${gif ? '<div class="demo-controls"><label class="file-label">Your animated GIF <input id="gif-file" type="file" accept="image/gif,.gif"></label><button class="button" id="gif-sample" type="button" disabled>Use sample</button></div>' : ""}
    <div class="demo-grid animation-preview">${canvas("animation-original", "Original timing")}${canvas("animation-smooth", "SmoothFrame")}</div>
    <div class="demo-controls"><button class="button" id="pause-animation" disabled>Pause</button><label class="control-label">Speed <select id="play-speed"><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select></label>
    <label class="control-label">${gif ? "Source FPS (average)" : "Source FPS"} <input id="source-fps" type="number" min="1" max="60" value="8" ${gif ? "readonly" : ""}></label>
    <label class="control-label">Target FPS <input id="target-fps" type="number" min="15" max="120" value="${input("fps").valueAsNumber || 60}"></label></div><p class="demo-info muted" id="demo-info" role="status">Decoding source frames…</p>`;
  let originalPlayer:
    Awaited<ReturnType<typeof SmoothFrame.createAnimation>> | undefined;
  let smoothPlayer: typeof originalPlayer;
  let animationRun = new AbortController();
  let playing = true;
  const start = async () => {
    animationRun.abort();
    animationRun = new AbortController();
    const request = AbortSignal.any([signal, animationRun.signal]);
    originalPlayer?.destroy();
    smoothPlayer?.destroy();
    originalPlayer = smoothPlayer = undefined;
    btn("pause-animation").disabled = true;
    for (const id of ["animation-original", "animation-smooth"]) {
      const element = get<HTMLCanvasElement>(id);
      element.getContext("2d")?.clearRect(0, 0, element.width, element.height);
    }
    const file = gif ? input("gif-file").files?.[0] : undefined;
    if (gif) btn("gif-sample").disabled = !file;
    get("demo-info").textContent = "Decoding source frames…";
    if (file) {
      try {
        const signature = await file.slice(0, 6).text();
        if (request.aborted) return;
        if (signature !== "GIF87a" && signature !== "GIF89a")
          throw new Error("Choose a GIF file.");
      } catch (error) {
        if (!request.aborted) get("demo-info").textContent = String(error);
        return;
      }
    }
    const setup = {
      ...options(),
      src: file ?? source,
      ...(file ? { cache: false } : {}),
      sourceFPS: input("source-fps").valueAsNumber || 8,
      targetFPS: input("target-fps").valueAsNumber || 60,
      signal: request,
    };
    const player = (id: string, engine?: string) => {
      const settings = {
        ...setup,
        engine,
        element: get<HTMLCanvasElement>(id),
        resizeElement: true,
      };
      return gif
        ? SmoothFrame.createAnimation(settings)
        : SmoothFrame.createSprite({
            ...settings,
            columns: 8,
            rows: 1,
            frames: 8,
          });
    };
    const started = performance.now();
    const results = await Promise.allSettled([
      player("animation-original", "original"),
      player("animation-smooth", setup.engine),
    ]);
    if (
      request.aborted ||
      results.some((result) => result.status === "rejected")
    ) {
      for (const item of results)
        if (item.status === "fulfilled") item.value.destroy();
      if (!request.aborted)
        get("demo-info").textContent = String(
          (
            results.find(
              (item) => item.status === "rejected",
            ) as PromiseRejectedResult
          ).reason,
        );
      return;
    }
    [originalPlayer, smoothPlayer] = results.map(
      (result) =>
        (result as PromiseFulfilledResult<NonNullable<typeof originalPlayer>>)
          .value,
    );
    const syncSpeed = () => {
      const speed = Number(select("play-speed").value);
      originalPlayer?.setPlaybackRate(speed);
      smoothPlayer?.setPlaybackRate(speed);
    };
    select("play-speed").onchange = syncSpeed;
    syncSpeed();
    if (gif)
      input("source-fps").value = (
        (smoothPlayer.sourceFrames / smoothPlayer.duration) *
        1000
      ).toFixed(1);
    btn("pause-animation").disabled = false;
    const toggle = () => {
      if (playing) {
        originalPlayer?.play();
        smoothPlayer?.play();
      } else {
        originalPlayer?.pause();
        smoothPlayer?.pause();
      }
      btn("pause-animation").textContent = playing ? "Pause" : "Play";
    };
    btn("pause-animation").onclick = () => {
      playing = !playing;
      toggle();
    };
    toggle();
    await smoothPlayer.ready;
    if (request.aborted) return;
    const stats = smoothPlayer.getStats();
    const playback = stats.heldTransitions
      ? `${stats.heldTransitions} transitions kept as source frames during preparation`
      : names[stats.backend];
    get("demo-info").textContent =
      `${smoothPlayer.sourceFrames} source frames · ${smoothPlayer.targetFrames} timeline samples per loop · ${playback} · ${Math.round(performance.now() - started)} ms preparation`;
  };
  if (gif) {
    input("gif-file").onchange = () => void start();
    btn("gif-sample").onclick = () => {
      input("gif-file").value = "";
      void start();
    };
    refreshPanel = () => {
      input("target-fps").value = input("fps").value;
      void start();
    };
  } else input("source-fps").onchange = () => void start();
  input("target-fps").onchange = () => void start();
  disposePanel = () => {
    animationRun.abort();
    originalPlayer?.destroy();
    smoothPlayer?.destroy();
  };
  codeBlock(
    demo,
    `<canvas id="player" width="224" height="224"></canvas>
<script type="module">
  ${apiImport}
  const player = await SmoothFrame.${gif ? "createAnimation" : "createSprite"}({
    src: "${gif ? "mascot.gif" : "mascot-sheet.png"}",${gif ? "" : " columns: 8, rows: 1, frames: 8, sourceFPS: 8,"}
    targetFPS: 60, element: document.querySelector("#player")
  });
  player.play();
</script>`,
  );
  await start();
}
for (const tab of document.querySelectorAll<HTMLButtonElement>("[data-panel]"))
  tab.onclick = () => {
    if (panel === tab.dataset.panel) return;
    for (const sibling of tab.parentElement!.querySelectorAll("button"))
      sibling.setAttribute("aria-pressed", String(sibling === tab));
    panel = tab.dataset.panel!;
    void mountPanel();
  };

let debugAbort = new AbortController(),
  debug: PreparedTransition | undefined,
  debugSources: Raster[] = [];
function drawDebug() {
  if (!debug) return;
  const view = get<HTMLCanvasElement>("debug-view");
  const mode = select("debug-mode").value;
  const p = input("debug-progress").valueAsNumber;
  get("debug-value").textContent = `${Math.round(p * 100)}%`;
  const flow = debug.motion;
  if (mode === "final" || !flow) {
    void debug.draw({ canvas: view }, p, 1);
    return;
  }
  if (mode.startsWith("warped")) {
    const forward = mode === "warped-a";
    const raster = compose([
      {
        image: debugSources[forward ? 0 : 1],
        weight: 1,
        warps: [
          {
            field: forward ? flow.forward : flow.backward,
            amount: forward ? p : 1 - p,
          },
        ],
      },
    ]);
    drawRaster(raster, { canvas: view });
    return;
  }
  drawRaster(debugSources[mode === "backward" ? 1 : 0], { canvas: view });
  const field = mode === "backward" ? flow.backward : flow.forward;
  const ctx = view.getContext("2d")!;
  const sx = view.width / debug.width,
    sy = view.height / debug.height;
  for (let i = 0; i < field.vectors.length; i += 3) {
    const x = ((i / 3) % field.columns) * field.step * sx,
      y = Math.floor(i / 3 / field.columns) * field.step * sy;
    const [dx, dy, confidence] = field.vectors.subarray(i, i + 3);
    const color = `hsla(${confidence * 100 + 10} 95% 58% / ${mode === "confidence" ? 0.65 : 0.85})`;
    if (mode === "confidence") {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, field.step * sx, field.step * sy);
    } else if (Math.hypot(dx, dy) > 0.5) {
      const endX = x + dx * sx,
        endY = y + dy * sy;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      ctx.stroke();
      ctx.fillRect(endX - 1, endY - 1, 2, 2);
    }
  }
}
async function prepareDebugger(
  from: string | Blob = paths[0][0],
  to: string | Blob = paths[2][2],
) {
  debugAbort.abort();
  debugAbort = new AbortController();
  const signal = debugAbort.signal;
  get("debug-info").textContent = "Estimating motion…";
  const isUpload = typeof from !== "string" || typeof to !== "string";
  try {
    const transition = await SmoothFrame.prepareTransition({
      ...options(),
      engine: "motion",
      from,
      to,
      signal,
      ...(isUpload ? { cache: false } : {}),
    });
    if (signal.aborted) {
      transition.dispose();
      return;
    }
    try {
      debugSources = (
        await Promise.all([load(from, signal), load(to, signal)])
      ).map((frame) => resize(frame, transition.width, transition.height));
    } catch (error) {
      transition.dispose();
      throw error;
    }
    if (signal.aborted) {
      transition.dispose();
      return;
    }
    debug?.dispose();
    debug = transition;
    get("debug-info").textContent =
      `${debug.width} × ${debug.height} working pixels. Green indicates higher confidence.`;
    drawDebug();
  } catch (error) {
    if (!signal.aborted) get("debug-info").textContent = String(error);
  }
}
input("debug-progress").oninput = drawDebug;
select("debug-mode").onchange = drawDebug;
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        if (!debug) void prepareDebugger();
      }
    },
    { rootMargin: "150px" },
  );
  observer.observe(get("debugger"));
} else void prepareDebugger();

const metrics: Record<string, string> = {
  "Cold preparation": "—",
  "Warm preparation": "—",
  "Frame generation": "—",
  "Rendering FPS": "—",
  "Active backend": "—",
  "Local disk cache": "—",
  "Cache hit rate": "—",
  "Memory estimate": "—",
  "Mascot assets": "—",
};
const metricArea = get("metrics");
const metricValue = new Map<string, HTMLElement>();
for (const [title, value] of Object.entries(metrics)) {
  const cell = Object.assign(document.createElement("div"), {
    className: "metric",
  });
  const strong = Object.assign(document.createElement("strong"), {
    textContent: value,
  });
  cell.append(
    Object.assign(document.createElement("span"), { textContent: title }),
    strong,
  );
  metricArea.append(cell);
  metricValue.set(title, strong);
}
const metric = (name: string, value: string) => {
  metricValue.get(name)!.textContent = value;
};
const ms = (value: number) => `${value.toFixed(1)} ms`;
const bytes = (value: number) => `${(value / 1024).toFixed(1)} KiB`;
let lastPoll = performance.now(),
  lastRenders = 0,
  size = 0;
setInterval(async () => {
  if (document.hidden) return;
  const cache = await SmoothFrame.cache.stats();
  metric("Local disk cache", bytes(cache.persistentBytes));
  metric(
    "Cache hit rate",
    cache.hits + cache.misses
      ? `${Math.round((100 * cache.hits) / (cache.hits + cache.misses))}%`
      : "—",
  );
  const state = mascot?.getStats();
  metric("Memory estimate", bytes(cache.memoryBytes + size));
  if (!state) return;
  const now = performance.now(),
    renders = state.renders - lastRenders;
  metric(
    "Rendering FPS",
    renders > 0 ? ((renders * 1000) / (now - lastPoll)).toFixed(1) : "Idle",
  );
  if (btn("bench").disabled === false && metrics["Active backend"] === "—")
    metric("Active backend", names[state.backend]);
  lastRenders = state.renders;
  lastPoll = now;
  const suffix = state.total
    ? `${state.prepared}/${state.total} fields · ${state.cacheHits} cached`
    : "Blend";
  get("mascot-status").textContent =
    state.total && state.prepared < state.total
      ? `Preparing motion · ${suffix}`
      : `${initialPrompt} · ${suffix}${state.preparationMs ? ` · ${ms(state.preparationMs)}` : ""}`;
}, 550);
void Promise.all(
  paths.flat().map(async (path) => (await (await fetch(path)).blob()).size),
)
  .then((values) =>
    metric("Mascot assets", bytes(values.reduce((a, b) => a + b, 0))),
  )
  .catch(() => undefined);
input("stats-enabled").onchange = () => {
  metricArea.hidden = !input("stats-enabled").checked;
};
btn("clear").onclick = async () => {
  btn("clear").disabled = true;
  await SmoothFrame.cache.clear();
  metric("Local disk cache", bytes(0));
  metric("Cache hit rate", "—");
  get("bench-status").textContent =
    "Cache cleared. Reload to prepare the mascot again, or run the benchmark.";
  btn("clear").disabled = false;
};
btn("bench").onclick = async () => {
  btn("bench").disabled = btn("clear").disabled = true;
  get("bench-status").textContent =
    "Measuring uncached preparation and repeat lookup…";
  let cold: PreparedTransition | undefined,
    warmed: PreparedTransition | undefined,
    repeat: PreparedTransition | undefined;
  try {
    const pair = {
      ...options(),
      from: asset("sad.png"),
      to: asset("surprised.png"),
    };
    const mode = pair.cache === "none" ? false : pair.cache;
    const start = performance.now();
    cold = await SmoothFrame.prepareTransition({ ...pair, cache: false });
    metric("Cold preparation", ms(performance.now() - start));
    warmed = await SmoothFrame.prepareTransition({ ...pair, cache: mode });
    warmed.dispose();
    const warm = performance.now();
    repeat = await SmoothFrame.prepareTransition({ ...pair, cache: mode });
    metric(
      "Warm preparation",
      repeat.cacheHit ? ms(performance.now() - warm) : "No hit",
    );
    const canvas = Object.assign(document.createElement("canvas"), {
      width: repeat.width,
      height: repeat.height,
    });
    const render = performance.now();
    for (let i = 1; i <= 12; i++) await repeat.draw({ canvas }, i / 13);
    metric(
      "Frame generation",
      `${ms((performance.now() - render) / 12)} / frame`,
    );
    metrics["Active backend"] = names[repeat.backend];
    metric("Active backend", names[repeat.backend]);
    size = repeat.width * repeat.height * 4 * 3;
    get("bench-status").textContent =
      `${repeat.width} × ${repeat.height} working pixels. Mean frame time over 12 draws. Warm measurement includes decoding and lookup.`;
  } catch (error) {
    get("bench-status").textContent = String(error);
  } finally {
    cold?.dispose();
    warmed?.dispose();
    repeat?.dispose();
    btn("bench").disabled = btn("clear").disabled = false;
  }
};
for (const id of ["engine", "quality", "scale", "strategy", "fps", "duration"])
  get(id).addEventListener("change", () => {
    clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      void mountMascot();
      if (refreshPanel) refreshPanel();
      else void mountPanel();
      if (debug && panel !== "upload") void prepareDebugger();
    }, 80);
  });
input("enabled").onchange = () => void mountMascot();

const docs = get("getting-started");
const script =
  '<script src="./smoothframe/smoothframe.auto.js" defer></script>';
const sections = [
  {
    title: "Getting started",
    body: "Add the classic script once. Mark an image with data-smooth and update its src as usual.",
    code: `${script}\n<img src="./assets/look-4.png" data-smooth alt="Mascot">`,
  },
  {
    title: "TypeScript API",
    body: "Prepare a pair once, then draw repeatedly into a Canvas 2D surface or request ImageData for a renderer you control.",
    code: `${apiImport}\nconst transition = await SmoothFrame.prepareTransition({\n  from: "idle.png", to: "happy.png", engine: "auto"\n});\nawait transition.draw({canvas}, 0.5);\ntransition.dispose();`,
  },
  {
    title: "Interactive mascot",
    body: "Pass an ordered 2D grid of raster states. Pointer input is mapped to normalized coordinates and interpolated across triangles.",
    code: `<canvas id="mascot" width="256" height="256"></canvas>\n<script type="module">\n  ${apiImport}\n  const states = [0, 1, 2].map(y => [0, 1, 2].map(x =>\n    "./assets/look-" + (y * 3 + x) + ".png"));\n  const mascot = await SmoothFrame.createStateMap({\n    element: document.querySelector("#mascot"), states, cache: "persistent"\n  });\n  mascot.bindPointer({smoothing: 0.15});\n</script>`,
  },
  {
    title: "Cache and diagnostics",
    body: "Use explicit persistent caching for reusable public assets and cache: false for private imagery. Motion fields are keyed by decoded pixel content.",
    code: `const stats = await SmoothFrame.getStats();\nconst capabilities = await SmoothFrame.getCapabilities();\nSmoothFrame.events.addEventListener("fallback", ({detail}) => {\n  console.log(detail);\n});`,
  },
];
for (const section of sections) {
  const card = document.createElement("article");
  card.innerHTML = `<h3>${esc(section.title)}</h3><p>${esc(section.body)}</p>`;
  codeBlock(card, section.code);
  docs.append(card);
}
void mountMascot();
void mountPanel();
