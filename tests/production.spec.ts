import { test, expect } from "@playwright/test";
import type * as Library from "../packages/smoothframe/src/index";
const source = "./assets/look-4.png";

test("production mascot moves from raster states and reloads with persistent hits", async ({
  page,
}) => {
  const errors: string[] = [];
  const workers: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("response", (response) => {
    if (response.status() >= 400)
      errors.push(`${response.status()} ${response.url()}`);
  });
  page.on("worker", (worker) => workers.push(worker.url()));
  await page.goto("./");
  await expect(
    page.getByRole("heading", { name: "Make raster animations smooth." }),
  ).toBeVisible();
  await expect(page.locator("#algorithm")).toHaveText(/Motion|WASM matcher/);
  expect(
    workers.some((url) => url.includes("/smoothframe-demo/assets/worker-")),
  ).toBe(true);
  const cell = page.locator("#pointer-area");
  const box = (await cell.boundingBox())!;
  const frame = () =>
    page
      .locator("#mascot-smooth")
      .evaluate((node: HTMLCanvasElement) => node.toDataURL());
  const before = await frame();
  await page.mouse.move(box.x + box.width * 0.73, box.y + box.height * 0.35);
  await expect.poll(frame).not.toBe(before);
  await expect(page.locator("#mascot-original")).toHaveAttribute(
    "src",
    /look-4\.png$/,
  );
  await page.locator("#enabled").uncheck();
  await expect(page.locator("#algorithm")).toHaveText("Off");
  await page.locator("#enabled").check();
  await expect(page.locator("#mascot-status")).toContainText(
    /16\/16 fields · 16 cached/,
  );
  await page.reload();
  await expect(page.locator("#mascot-status")).toContainText(
    /16\/16 fields · 16 cached/,
  );
  expect(errors).toEqual([]);
});

test("the hero uses the original key pose and keeps its shadow during interpolation", async ({
  page,
}) => {
  await page.goto("./");
  await expect(page.locator("#mascot-status")).toContainText("16/16 fields");
  const result = await page.evaluate(async () => {
    const original =
      document.querySelector<HTMLImageElement>("#mascot-original")!;
    const hero = document.querySelector<HTMLCanvasElement>("#mascot-smooth")!;
    await original.decode();
    const ref = Object.assign(document.createElement("canvas"), {
      width: hero.width,
      height: hero.height,
    });
    const ctx = ref.getContext("2d")!;
    ctx.drawImage(original, 0, 0, hero.width, hero.height);
    const expected = ctx.getImageData(0, 0, ref.width, ref.height).data;
    const smooth = hero.getContext("2d")!;
    const actual = smooth.getImageData(0, 0, hero.width, hero.height).data;
    const matchesKey = actual.every((value, i) => value === expected[i]);
    const area = document.querySelector("#pointer-area")!;
    const rect = area.getBoundingClientRect();
    area.dispatchEvent(
      new PointerEvent("pointermove", {
        clientX: rect.left + rect.width * 0.25,
        clientY: rect.top + rect.height * 0.25,
      }),
    );
    return {
      matchesKey,
      originalShadow: expected[(227 * hero.width + 128) * 4 + 3],
    };
  });
  expect(result.matchesKey).toBe(true);
  expect(result.originalShadow).toBeGreaterThan(60);
  await expect
    .poll(() =>
      page
        .locator("#mascot-smooth")
        .evaluate(
          (hero: HTMLCanvasElement) =>
            hero.getContext("2d")!.getImageData(128, 227, 1, 1).data[3],
        ),
    )
    .toBe(result.originalShadow);
});

test("the mascot clarifies and holds an intermediate pose until movement resumes", async ({
  page,
}) => {
  await page.goto("./");
  await expect(page.locator("#mascot-status")).toContainText("16/16 fields");
  const area = page.locator("#pointer-area");
  const canvas = page.locator("#mascot-smooth");
  const read = () =>
    canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
  const keyPose = await read();
  const active = await area.evaluate(async (element) => {
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(
      new PointerEvent("pointermove", {
        clientX: rect.left + rect.width * 0.72,
        clientY: rect.top + rect.height * 0.36,
      }),
    );
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const canvas = document.querySelector<HTMLCanvasElement>("#mascot-smooth")!;
    const eye = canvas.getContext("2d")!.getImageData(96, 116, 28, 1).data;
    return {
      frame: canvas.toDataURL(),
      brightPixels: eye.filter((value, i) => i % 4 === 1 && value >= 244)
        .length,
    };
  });
  const moving = active.frame;
  expect(active.brightPixels).toBeGreaterThanOrEqual(9);
  expect(moving === keyPose).toBe(false);
  await expect.poll(async () => (await read()) !== moving).toBe(true);
  // The blend settles, then the rendered pixels hold until the pointer moves.
  await page.waitForTimeout(420);
  const settled = await read();
  expect(settled !== keyPose && settled !== moving).toBe(true);
  await page.waitForTimeout(150);
  expect((await read()) === settled).toBe(true);
  const box = (await area.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.61, box.y + box.height * 0.44);
  await expect.poll(async () => (await read()) !== settled).toBe(true);
});

test("keeps the Custom images mascot outline, face, and smile aligned", async ({
  page,
}) => {
  await page.goto("./");
  const scores = await page.evaluate(async () => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    const { webgpu } = await SmoothFrame.getCapabilities();
    const midpoint = new Image();
    midpoint.src = "./assets/look-4.png";
    await midpoint.decode();
    const referenceCanvas = Object.assign(document.createElement("canvas"), {
      width: midpoint.naturalWidth,
      height: midpoint.naturalHeight,
    });
    const referenceContext = referenceCanvas.getContext("2d")!;
    referenceContext.drawImage(midpoint, 0, 0);
    const ideal = referenceContext.getImageData(
      0,
      0,
      referenceCanvas.width,
      referenceCanvas.height,
    ).data;
    const check = (reference: ImageData, frame: ImageData) => {
      const { width, height } = reference;
      let overlap = 0,
        union = 0;
      // The bundled 256px states differ by a 38 × 30 pixel body shift.
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const expected =
            x >= 22 &&
            y >= 17 &&
            reference.data[((y - 17) * width + x - 22) * 4 + 3] >= 128;
          const actual = frame.data[(y * width + x) * 4 + 3] >= 128;
          if (expected || actual) union++;
          if (expected && actual) overlap++;
        }
      }
      return overlap / union;
    };
    const result = [];
    const cpu = new Map<number, Uint8ClampedArray>();
    for (const engine of webgpu ? ["motion", "webgpu"] : ["motion"]) {
      const transition = await SmoothFrame.prepareTransition({
        from: "./assets/look-0.png",
        to: "./assets/look-8.png",
        quality: "medium",
        engine,
        cache: false,
      });
      try {
        const reference = await transition.getFrame(0);
        const canvas = Object.assign(document.createElement("canvas"), {
          width: reference.width,
          height: reference.height,
        });
        await transition.draw({ canvas }, 0.57, 1);
        const frame = canvas
          .getContext("2d")!
          .getImageData(0, 0, canvas.width, canvas.height);
        await transition.draw({ canvas }, 0.5, 1);
        const held = canvas
          .getContext("2d")!
          .getImageData(0, 0, canvas.width, canvas.height).data;
        let error = 0;
        for (let i = 0; i < ideal.length; i += 4) {
          error += Math.abs(held[i + 3] - ideal[i + 3]);
          for (let c = 0; c < 3; c++)
            error +=
              Math.abs(
                held[i + c] * held[i + 3] - ideal[i + c] * ideal[i + 3],
              ) / 255;
        }
        await transition.draw({ canvas }, 0.46, 1);
        const smile = canvas
          .getContext("2d")!
          .getImageData(117, 142, 23, 14).data;
        const smilePixels = smile.reduce(
          (count, value, i) => count + Number(i % 4 === 0 && value >= 128),
          0,
        );
        let rendererDifference = 0;
        let shadowError = 0;
        const ctx = canvas.getContext("2d")!;
        for (const p of [0.46, 0.5, 0.58]) {
          await transition.draw({ canvas }, p, 1);
          await transition.gpuCompleted?.();
          const actual = ctx.getImageData(
            0,
            0,
            canvas.width,
            canvas.height,
          ).data;
          let alphaError = 0;
          for (let y = 225; y < 244; y++)
            for (let x = 70; x < 185; x++) {
              const alpha = (y * canvas.width + x) * 4 + 3;
              alphaError += Math.abs(actual[alpha] - ideal[alpha]);
            }
          shadowError = Math.max(shadowError, alphaError / (19 * 115));
          const baseline = cpu.get(p);
          if (!baseline) {
            cpu.set(p, actual);
            continue;
          }
          let sum = 0;
          for (let i = 0; i < actual.length; i += 4) {
            sum += Math.abs(actual[i + 3] - baseline[i + 3]);
            for (let c = 0; c < 3; c++)
              sum +=
                Math.abs(
                  actual[i + c] * actual[i + 3] -
                    baseline[i + c] * baseline[i + 3],
                ) / 255;
          }
          rendererDifference = Math.max(
            rendererDifference,
            sum / actual.length,
          );
        }
        result.push({
          actual: transition.backend,
          requested: engine,
          score: check(reference, frame),
          midpointError: error / ideal.length,
          smilePixels,
          rendererDifference,
          shadowError,
        });
      } finally {
        transition.dispose();
      }
    }
    return result;
  });
  for (const {
    actual,
    requested,
    score,
    midpointError,
    smilePixels,
    rendererDifference,
    shadowError,
  } of scores) {
    expect(actual).toBe(requested);
    expect(score).toBeGreaterThan(0.98);
    expect(midpointError).toBeLessThan(1.9);
    expect(smilePixels).toBeGreaterThanOrEqual(52);
    expect(smilePixels).toBeLessThanOrEqual(64);
    expect(rendererDifference).toBeLessThan(0.7);
    expect(shadowError).toBeLessThan(2);
  }
});

test("plays a local animated GIF in both previews", async ({ page }) => {
  await page.goto("./");
  const status = page.locator("#demo-info");
  await expect(status).toContainText("8 source frames");
  const picker = page.getByLabel("Your animated GIF");
  await picker.setInputFiles({
    name: "invalid.gif",
    mimeType: "image/gif",
    buffer: Buffer.from("Not a GIF"),
  });
  await expect(status).toContainText("Choose a GIF file.");
  const sampleRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/assets/mascot.gif"))
      sampleRequests.push(request.url());
  });
  await picker.setInputFiles({
    name: "wide.gif",
    mimeType: "image/gif",
    buffer: Buffer.from(
      "R0lGODlhGAAIAIEAAO7u7gAzmQAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAGAAAACwAAAAAGAAIAAAIJwABCBxIsKBBggESKjzIcKDChQ0ZPkwYUeLEigcnBsBoUCPHjx8DAgAh+QQBGAACACwBAAEAFgAGAIHu7u4AM5kAAAAAAAAIKwABCBwooKDBgwESKhxI8KBDhQsZAnD4EGIAiRMpGrR4UaLGjRYxfizIMSAAOw==",
      "base64",
    ),
  });
  await expect(status).toContainText("2 source frames");
  await expect(page.getByRole("button", { name: "Use sample" })).toBeEnabled();
  for (const id of ["animation-original", "animation-smooth"]) {
    const canvas = page.locator("#" + id);
    await expect(canvas).toHaveAttribute("width", "24");
    await expect(canvas).toHaveAttribute("height", "8");
    expect(await canvas.boundingBox()).toMatchObject({ width: 24, height: 8 });
    await expect
      .poll(() =>
        canvas.evaluate((element: HTMLCanvasElement) =>
          element
            .getContext("2d")!
            .getImageData(0, 0, element.width, element.height)
            .data.some((component, index) => index % 4 === 3 && component > 0),
        ),
      )
      .toBe(true);
  }
  expect(sampleRequests).toHaveLength(0);
  await page.getByRole("button", { name: "Use sample" }).click();
  await expect(status).toContainText("8 source frames");
  await expect(page.getByRole("button", { name: "Use sample" })).toBeDisabled();
  expect(sampleRequests).toHaveLength(1);
});

test("applies animation scale once and prepares the latest paused seek", async ({
  page,
}) => {
  await page.goto("./");
  const result = await page.evaluate(async () => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    const frames = Array.from({ length: 18 }, (_, i) => {
      const pixels = new ImageData(160, 96);
      for (let y = 16; y < 72; y++)
        for (let x = 8 + i * 4; x < 42 + i * 4; x++) {
          const index = (y * pixels.width + x) * 4;
          pixels.data.set([30 + i * 10, 100, 30, 255], index);
        }
      return pixels;
    });
    const originalElement = document.createElement("canvas");
    const widths: number[] = [];
    const listen = (event: Event) =>
      widths.push((event as CustomEvent<{ width: number }>).detail.width);
    SmoothFrame.events.addEventListener("processing", listen);
    const player = await SmoothFrame.createAnimation({
      frames,
      originalElement,
      resizeElement: true,
      engine: "motion",
      resolutionScale: 0.5,
      cache: false,
    });
    try {
      await player.ready;
      player.seek(14.5 / frames.length);
      player.seek(16.5 / frames.length);
      const before = originalElement.toDataURL();
      const start = performance.now();
      while (
        player.canvas.toDataURL() === before &&
        performance.now() - start < 6000
      )
        await new Promise(requestAnimationFrame);
      const latestPosition = originalElement
        .getContext("2d")!
        .getImageData(39, 20, 1, 1).data[0];
      return {
        canvas: [player.canvas.width, player.canvas.height],
        original: [originalElement.width, originalElement.height],
        widths: [...new Set(widths)],
        interpolated: player.canvas.toDataURL() !== before,
        latestPosition,
        matcher: player.getStats().matcher,
      };
    } finally {
      player.destroy();
      SmoothFrame.events.removeEventListener("processing", listen);
    }
  });
  expect(result).toEqual({
    canvas: [80, 48],
    original: [80, 48],
    widths: [80],
    interpolated: true,
    latestPosition: 190,
    matcher: "motion",
  });
});

test("fits differently shaped uploads without stretching or duplicate preparation", async ({
  page,
}) => {
  await page.goto("./");
  await expect(page.locator("#demo-info")).toContainText("8 source frames");
  await page.evaluate(() => {
    const fetchResource = window.fetch.bind(window);
    window.fetch = (...args) => {
      if (typeof args[0] === "string" && /look-(0|8)\.png$/.test(args[0]))
        document.body.dataset.pairFetches = String(
          Number(document.body.dataset.pairFetches ?? 0) + 1,
        );
      return fetchResource(...args);
    };
  });
  await page
    .getByRole("button", { name: "Custom images", exact: true })
    .click();
  await expect(page.locator("#debug-info")).toContainText("working pixels");
  await expect(page.locator("body")).toHaveAttribute("data-pair-fetches", "2");
  const png = async (width: number, height: number) =>
    Buffer.from(
      await page.evaluate(
        ([w, h]) => {
          const canvas = Object.assign(document.createElement("canvas"), {
            width: w,
            height: h,
          });
          canvas.getContext("2d")!.fillRect(0, 0, w, h);
          return canvas.toDataURL().split(",")[1];
        },
        [width, height],
      ),
      "base64",
    );
  await page.locator("#file-a").setInputFiles({
    name: "wide.png",
    mimeType: "image/png",
    buffer: await png(96, 24),
  });
  await page.locator("#file-b").setInputFiles({
    name: "tall.png",
    mimeType: "image/png",
    buffer: await png(24, 96),
  });
  await expect(page.locator("#demo-info")).toContainText("96 × 96");
  const canvas = page.locator("#upload-motion");
  const alpha = () =>
    canvas.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext("2d")!;
      return [
        [0.5, 0.15],
        [0.15, 0.5],
        [0.5, 0.5],
      ].map(
        ([x, y]) =>
          ctx.getImageData(
            Math.floor(x * el.width),
            Math.floor(y * el.height),
            1,
            1,
          ).data[3],
      );
    });
  await page.locator("#upload-progress").press("Home");
  await expect.poll(alpha).toEqual([0, 255, 255]);
  await page.locator("#upload-progress").press("End");
  await expect.poll(alpha).toEqual([255, 0, 255]);
  await page.locator("#file-b").setInputFiles({
    name: "wide-b.png",
    mimeType: "image/png",
    buffer: await png(96, 24),
  });
  await expect(page.locator("#demo-info")).toContainText("96 × 24");
  await expect(canvas).toHaveAttribute("width", "96");
  await expect(canvas).toHaveAttribute("height", "24");
});

test("WebGPU animation shares textures across adjacent prepared pairs", async ({
  page,
}) => {
  await page.route("**/gpu-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>GPU test</title>",
    }),
  );
  await page.goto("./gpu-test.html");
  const result = await page.evaluate(async () => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    if (!(await SmoothFrame.getCapabilities()).webgpu) return;
    const upload = GPUQueue.prototype.copyExternalImageToTexture;
    let uploads = 0;
    GPUQueue.prototype.copyExternalImageToTexture = function (...args) {
      uploads++;
      return upload.apply(this, args);
    };
    const frames = Array.from({ length: 4 }, (_, i) => {
      const frame = new ImageData(48, 48);
      for (let y = 12; y < 36; y++)
        for (let x = 6 + i * 4; x < 23 + i * 4; x++)
          frame.data.set([80, 120, 25, 255], (y * 48 + x) * 4);
      return frame;
    });
    const player = await SmoothFrame.createAnimation({
      frames,
      engine: "webgpu",
      sourceFPS: 0.1,
      cache: false,
    });
    const waitForUploads = async (count: number) => {
      const start = performance.now();
      while (uploads < count && performance.now() - start < 6000)
        await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return uploads;
    };
    try {
      await player.ready;
      player.play();
      const firstWindow = await waitForUploads(3);
      player.seek(0.35);
      const secondWindow = await waitForUploads(4);
      return {
        firstWindow,
        secondWindow,
        renderer: player.getStats().renderer,
      };
    } finally {
      player.destroy();
      GPUQueue.prototype.copyExternalImageToTexture = upload;
    }
  });
  test.skip(!result, "WebGPU is unavailable on this browser");
  expect(result).toEqual({
    firstWindow: 3,
    secondWindow: 4,
    renderer: "webgpu",
  });
});

test("distinguishes memory and IndexedDB hits and evicts by disk budget", async ({
  page,
}) => {
  await page.route("**/cache-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Cache test</title>",
    }),
  );
  await page.goto("./cache-test.html");
  const prepare = () =>
    page.evaluate(async () => {
      const url = new URL("./smoothframe/index.js", document.baseURI).href;
      const { SmoothFrame } = (await import(
        /* @vite-ignore */ url
      )) as typeof Library;
      const options = {
        from: "./assets/look-0.png",
        to: "./assets/look-8.png",
        engine: "motion",
        cache: "persistent" as const,
      };
      const handle = await SmoothFrame.prepareTransition(options);
      const repeat = await SmoothFrame.prepareTransition(options);
      const sources = [handle.cacheSource ?? "miss", repeat.cacheSource];
      handle.dispose();
      repeat.dispose();
      const start = performance.now();
      while (
        !(await SmoothFrame.cache.stats()).entries &&
        performance.now() - start < 6000
      )
        await new Promise(requestAnimationFrame);
      return { sources, stats: await SmoothFrame.cache.stats() };
    });
  const first = await prepare();
  expect(first.sources).toEqual(["miss", "memory"]);
  expect(first.stats.entries).toBe(1);
  expect(first.stats.persistentBytes).toBeGreaterThan(0);
  await page.reload();
  const second = await prepare();
  expect(second.sources).toEqual(["indexeddb", "memory"]);
  expect(second.stats.diskHits).toBe(1);
  const pruned = await page.evaluate(async () => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    await SmoothFrame.cache.prune(0);
    return SmoothFrame.cache.stats();
  });
  expect(pruned).toMatchObject({
    entries: 0,
    memoryBytes: 0,
    persistentBytes: 0,
  });
});

test("preserves GIF transparency and timing across metadata blocks", async ({
  page,
}) => {
  await page.goto("./");
  // The first graphic control is separated from its image by a comment and a
  // loop extension. Index 5 is transparent and index 1 is opaque black.
  const gif =
    "R0lGODlhCAAIAIIAAP8AAAAAAB6+UP//AAD//wYFBAAA//8A/yH5BAkyAAUAIf4BWAAh/wtORVRTQ0FQRTIuMAMBAAAALAAAAAAIAAgAAAgYAAsIHEiw4EABCAsiFKBQQICGDA1KLBgQACH5BAkeAAUALAMAAgADAAQAgv8AAAAAAB6+UP//AAD//wYFBAAA//8A/wgJAAUIHCggAMGAADs=";
  const result = await page.evaluate(async (encoded) => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    const src = new Blob(
      [Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))],
      {
        type: "image/gif",
      },
    );
    const player = await SmoothFrame.createAnimation({
      src,
      engine: "original",
      cache: false,
    });
    try {
      const ctx = player.canvas.getContext("2d")!;
      const pixels = [0, 0.8].map((progress) => {
        player.seek(progress);
        return {
          cornerAlpha: ctx.getImageData(0, 0, 1, 1).data[3],
          blackPixel: Array.from(ctx.getImageData(4, 4, 1, 1).data),
        };
      });
      return { duration: player.duration, pixels };
    } finally {
      player.destroy();
    }
  }, gif);
  expect(result.duration).toBe(800);
  expect(result.pixels).toEqual([
    { cornerAlpha: 0, blackPixel: [0, 0, 0, 255] },
    { cornerAlpha: 0, blackPixel: [0, 0, 0, 255] },
  ]);
});

test("holds an original GIF frame when interpolation dissolves the silhouette", async ({
  page,
}) => {
  await page.goto("./");
  // An opaque square translates, then cuts to a single distant pixel.
  const gif =
    "R0lGODlhIAAYAIEAAAAAADKgKP//oAhCIiH/C05FVFNDQVBFMi4wAwEAAAAh+QQJCgAAACwAAAAAIAAYAAAIXQABCBxIsKDBgwgTKlzIsKHDhxAjSpxoMIDFixgxSgwgoGPHjBc3evwIMoDIkSVNRkwJciNLjStLDpg5wKJLkDRrqoSYMqfNmDhp/uT5MiTQohSTKl3KtKnTpxIDAgAh+QQJCgAAACwIAAYADgAMAIEAAAAyoCj//6AIQiIIKAADCBxIsKCAgwcLEkSYUKFAhgIcSpxIkeKAiwMsYtR4kWPGiiAVBgQAIfkECQoAAAAsHwAAAAEAAQCBAAAAMqAo//+gCEIiCAQABQQEADs=";
  const result = await page.evaluate(async (encoded) => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    const src = new Blob(
      [Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))],
      { type: "image/gif" },
    );
    const [original, motion, blend] = await Promise.all(
      ["original", "motion", "blend"].map((engine) =>
        SmoothFrame.createAnimation({ src, engine, cache: false }),
      ),
    );
    const frame = (player: typeof original, progress: number) => {
      player.seek(progress);
      return player.canvas.toDataURL();
    };
    try {
      await Promise.all([motion.ready, blend.ready]);
      return {
        smoothTranslation: frame(original, 1 / 6) !== frame(motion, 1 / 6),
        heldCut: frame(original, 0.5) === frame(motion, 0.5),
        explicitBlend: frame(original, 0.5) !== frame(blend, 0.5),
        heldTransitions: motion.getStats().heldTransitions,
      };
    } finally {
      for (const player of [original, motion, blend]) player.destroy();
    }
  }, gif);
  expect(result).toEqual({
    smoothTranslation: true,
    heldCut: true,
    explicitBlend: true,
    heldTransitions: 2,
  });
});

test("moves a small GIF sprite as a whole and preserves its loop reset", async ({
  page,
}) => {
  await page.goto("./");
  // Four poses of a small two-color vehicle sliding left with a hard loop reset.
  const gif =
    "R0lGODlheAAYAIEAAAAAAPCtCks8CAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQJFAAAACwAAAAAeAAYAAAIhwABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkygBCFjJsmXKlx0DyJwJs+bGmTRt6rSIU+bOnxN7BgBK9KHQokgXHk3KVKjTnEx/Pn0aFehUp1WlXu2ZdedWrl1tyhQwk+zYskPD1vyKU+1atj7dyp1Lt27RgAAh+QQJFAAAACxDAAYAEAAPAIEAAADwrQpLPAgAAAAIOwABCAQgoKDBgwMTAgjAsKFChQ0dPhwYkeFEihUvCqwYQOPCjBg5ihxJsqTJkyhTchTQkCVDlwFgpgwIACH5BAkUAAAALCUABgAQAA8AgQAAAPCtCks8CAAAAAg8AAEIBCCgoMGDAxMCCMCwoUKFDR0+HBiR4USKFS8KrBhA48KMGDmKHEmypMmTKCMKaLiSYcsAL1PKDBAQACH5BAkUAAAALAcABgAQAA8AgQAAAPCtCks8CAAAAAg7AAEIBCCgoMGDAxMCCMCwoUKFDR0+HBiR4USKFS8KrBhA48KMGDmKHEmypMmTKFNyFNCQJUOXAWCmDAgAOw==";
  const result = await page.evaluate(async (encoded) => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    const src = new Blob(
      [Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))],
      { type: "image/gif" },
    );
    const player = await SmoothFrame.createAnimation({
      src,
      engine: "motion",
      cache: false,
    });
    try {
      await player.ready;
      const { canvas } = player;
      const ctx = canvas.getContext("2d")!;
      player.seek(0);
      const source = ctx.getImageData(95, 4, 20, 19).data;
      player.seek(0.1); // 40% of the first frame interval, after a 12-pixel shift.
      const moved = ctx.getImageData(83, 4, 20, 19).data;
      const preserved = moved.every((value, i) => value === source[i]);
      const engine = player.getStats().backend;
      player.seek(0.75001);
      const last = canvas.toDataURL();
      player.seek(0.88);
      return {
        preserved,
        engine,
        noReverseSweep: last === canvas.toDataURL(),
        reasons: player.getStats().fallbackReasons,
      };
    } finally {
      player.destroy();
    }
  }, gif);
  expect(result).toEqual({
    preserved: true,
    engine: "sprite-translation",
    noReverseSweep: true,
    reasons: ["loop-wrap"],
  });
});

test("moves a subject over an opaque GIF backdrop without dragging the sky", async ({
  page,
}) => {
  await page.goto("./");
  const gif =
    "R0lGODlheAAYAIEAAPqbMPhwHQAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQEFAAAACwAAAAAeAAYAAAIdwADCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDiiwIoKTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izat3KtavXr2DDih1LtqzZkgEBACH5BAUUAAQALFsACgAdAAkAgfqbMCMcKP//6PhwHQg4AAkIHEiwYMEABhMqNBgA4cKHCRsqbEixosWLDiNi3FgRIkeOEAk4tBgyJEmIAgikTMmwY8mBAQEAIfkEBRQABAAsPQAKADsACQCB+pswIxwo///o+HAdCF8ACQgcSLBgwQAGEypUCGChQ4UBED6cSBBAQ4oUI2LEaBFixI8gQ4pcaLGkyZMoLyYUyZKlw5QwTz5sSVPiy5gwJ0oMuTHhRZk9V4KcKIBA0aI+TU5syFTox6AMlfYMCAAh+QQFFAAEACwfAAoAOwAJAIH6mzAjHCj//+j4cB0IXwAJCBxIsGDBAAYTKlQIYKFDhQEQPpxIEEBDihQjYsRoEWLEjyBDilxosaTJkygvJhTJkqXDlDBPPmxJU+LLmDAnSgy5MeFFmT1XgpwogEDRoj5NTmzIVOjHoAyV9gwIACH5BAUUAAIALB8ACgAdAAkAgfqbMPhwHQAAAAAAAAg1AAUIHEiwYEEABhMqNAgA4cKHCRsqbEixosWLDiNi3FgRIkeOEAU4tBgyJEmPIlMy7FhyYEAAOw==";
  const result = await page.evaluate(async (encoded) => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    const src = new Blob(
      [Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))],
      { type: "image/gif" },
    );
    const player = await SmoothFrame.createAnimation({
      src,
      engine: "motion",
      cache: false,
    });
    try {
      await player.ready;
      const ctx = player.canvas.getContext("2d")!;
      const color = (x: number, y: number) =>
        Array.from(ctx.getImageData(x, y, 1, 1).data);
      player.seek(0.201);
      const originalPlane = color(101, 14);
      player.seek(0.28);
      return {
        engine: player.getStats().backend,
        originalPlane,
        movedPlane: color(89, 14),
        oldPosition: color(101, 14),
        sky: color(8, 2),
      };
    } finally {
      player.destroy();
    }
  }, gif);
  expect(result).toEqual({
    engine: "sprite-translation",
    originalPlane: [35, 28, 40, 255],
    movedPlane: [35, 28, 40, 255],
    oldPosition: [250, 155, 48, 255],
    sky: [248, 112, 29, 255],
  });
});

test("keeps the sample GIF background transparent throughout playback", async ({
  page,
}) => {
  await page.goto("./");
  const checks = await page.evaluate(async () => {
    const url = new URL("./smoothframe/index.js", document.baseURI).href;
    const { SmoothFrame } = (await import(
      /* @vite-ignore */ url
    )) as typeof Library;
    const players = await Promise.all(
      ["original", "motion"].map((engine) =>
        SmoothFrame.createAnimation({
          src: "./assets/mascot.gif",
          engine,
          cache: false,
        }),
      ),
    );
    try {
      await Promise.all(players.map((player) => player.ready));
      return players.map((player) => {
        const { width, height } = player.canvas;
        const ctx = player.canvas.getContext("2d")!;
        const corners = [
          [0, 0],
          [width - 1, 0],
          [0, height - 1],
          [width - 1, height - 1],
        ];
        let maxCornerAlpha = 0;
        let minCenterAlpha = 255;
        for (let i = 0; i < 32; i++) {
          player.seek(i / 32);
          for (const [x, y] of corners)
            maxCornerAlpha = Math.max(
              maxCornerAlpha,
              ctx.getImageData(x, y, 1, 1).data[3],
            );
          minCenterAlpha = Math.min(
            minCenterAlpha,
            ctx.getImageData(width / 2, height / 2, 1, 1).data[3],
          );
        }
        return { maxCornerAlpha, minCenterAlpha };
      });
    } finally {
      for (const player of players) player.destroy();
    }
  });
  for (const check of checks) {
    expect(check.maxCornerAlpha).toBe(0);
    expect(check.minCenterAlpha).toBeGreaterThan(0);
  }
});

test("GIF, sprite, uploads, field views and measured benchmark", async ({
  page,
}) => {
  await page.goto("./");
  await expect(page.locator("#demo-info")).toContainText("8 source frames");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Sprite sheet", exact: true }).click();
  await expect(page.locator("#demo-info")).toContainText(
    "timeline samples per loop",
  );
  await page.locator("#play-speed").selectOption("2");
  await page
    .getByRole("button", { name: "Custom images", exact: true })
    .click();
  await page
    .locator("#file-a")
    .setInputFiles("apps/playground/public/assets/look-0.png");
  await page
    .locator("#file-b")
    .setInputFiles("apps/playground/public/assets/look-8.png");
  await expect(page.locator("#demo-info")).toContainText(
    "uploads stay in memory",
  );
  const frame = () =>
    page
      .locator("#upload-motion")
      .evaluate((node: HTMLCanvasElement) => node.toDataURL());
  const before = await frame();
  await page.locator("#upload-progress").focus();
  await page.keyboard.press("Home");
  await expect(page.locator("#upload-value")).toHaveText("0%");
  await expect.poll(frame).not.toBe(before);
  await expect(page.locator("#debug-info")).toContainText("working pixels");
  for (const mode of [
    "backward",
    "confidence",
    "warped-a",
    "warped-b",
    "final",
  ])
    await page.locator("#debug-mode").selectOption(mode);
  await page.getByRole("button", { name: "Run benchmark" }).click();
  await expect(page.locator("#bench-status")).toContainText("Mean frame time");
  await expect(
    page.locator(".metric").filter({ hasText: "Warm preparation" }),
  ).toContainText(/\d+\.\d ms/);
  await page.getByRole("button", { name: "Clear cache" }).click();
  await expect(page.locator("#bench-status")).toContainText("Cache cleared");
});

test("auto-init observes dynamic images and cancels older transitions", async ({
  page,
}) => {
  await page.goto("./");
  await page.addScriptTag({ url: "./smoothframe/smoothframe.auto.js" });
  await page.evaluate(async () => {
    const sf = (
      window as unknown as { SmoothFrame: typeof Library.SmoothFrame }
    ).SmoothFrame;
    const history: string[] = [];
    document.body.dataset.events = "";
    for (const name of ["transitionstart", "transitioncancel", "transitionend"])
      sf.events.addEventListener(name, () => {
        history.push(name);
        document.body.dataset.events = history.join(" ");
      });
    const img = Object.assign(new Image(100, 100), {
      id: "declarative-test",
      src: "./assets/look-4.png",
      alt: "Test",
    });
    img.dataset.smooth = "";
    img.dataset.smoothDuration = "1000";
    img.dataset.smoothEngine = "blend";
    document.body.prepend(img);
    await img.decode();
    img.scrollIntoView();
  });
  const image = page.locator("#declarative-test");
  await page.waitForTimeout(600);
  await image.evaluate((img: HTMLImageElement) => {
    img.src = "./assets/happy.png";
  });
  await expect(page.locator("body")).toHaveAttribute(
    "data-events",
    /transitionstart/,
  );
  await image.evaluate((img: HTMLImageElement) => {
    img.src = "./assets/angry.png";
    img.src = "./assets/sad.png";
  });
  await expect(page.locator("body")).toHaveAttribute(
    "data-events",
    /transitioncancel.*transitionend/,
  );
  await expect(image).toHaveAttribute("src", "./assets/sad.png");
  await expect(image).toHaveCSS("opacity", "1");
  await image.evaluate((img) => img.remove());
  await expect(page.locator('body > canvas[aria-hidden="true"]')).toHaveCount(
    0,
  );
});

test("module API, exact endpoints, worker and backend fallback", async ({
  page,
}, info) => {
  await page.goto("./");
  const result = await page.evaluate(
    async ({ src }) => {
      const location = new URL("./smoothframe/index.js", document.baseURI).href;
      const { SmoothFrame } = (await import(
        /* @vite-ignore */ location
      )) as typeof Library;
      const t = await SmoothFrame.prepareTransition({
        from: src,
        to: "./assets/look-8.png",
        engine: "webgpu",
        cache: "persistent",
      });
      const canvas = Object.assign(document.createElement("canvas"), {
        width: 128,
        height: 128,
      });
      const a = await t.getFrame(0);
      const b = await t.getFrame(1);
      await t.draw({ canvas }, 0.6);
      const view = canvas.getContext("2d")!.getImageData(0, 0, 128, 128);
      const capabilities = await SmoothFrame.getCapabilities();
      const backend = t.backend;
      const gpuSurface = !!t.renderGPU?.(0.4);
      t.dispose();
      const reversed = await SmoothFrame.prepareTransition({
        from: "./assets/look-8.png",
        to: src,
        engine: "motion",
        cache: "persistent",
      });
      const hit = reversed.cacheHit;
      reversed.dispose();
      return {
        a: a.width,
        b: b.height,
        visible: view.data.some((value, i) => i % 4 === 3 && value > 200),
        capabilities,
        backend,
        gpuSurface,
        hit,
      };
    },
    { src: source },
  );
  expect(result.a).toBe(256);
  expect(result.b).toBe(256);
  expect(result.visible).toBe(true);
  expect(result.hit).toBe(true);
  if (result.capabilities.webgpu) {
    expect(result.backend).toBe("webgpu");
    expect(result.gpuSurface).toBe(true);
  } else expect(["motion", "wasm"]).toContain(result.backend);
  info.annotations.push({ type: "backend", description: result.backend });
});

test("reduced motion, unsupported worker and narrow viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() =>
    Object.defineProperty(window, "Worker", { value: undefined }),
  );
  await page.goto("./");
  await expect(page.locator("#algorithm")).toHaveText(/Motion|WASM matcher/);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page
    .getByRole("button", { name: "Image morphing", exact: true })
    .click();
  await page.getByRole("button", { name: "Happy", exact: true }).click();
  await expect(page.locator("#enhanced-img")).toHaveAttribute(
    "src",
    /happy\.png$/,
  );
  await expect(page.locator("#enhanced-img")).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("uses a single raster CSS background and restores the element", async ({
  page,
}) => {
  await page.goto("./");
  await page.addScriptTag({ url: "./smoothframe/smoothframe.auto.js" });
  await page.evaluate(() => {
    const sheet = document.createElement("style");
    sheet.textContent =
      '#bg-mascot { width:160px;height:135px;background:center/contain no-repeat url("./assets/look-4.png") } #bg-mascot.changed { background-image:url("./assets/happy.png") }';
    document.head.append(sheet);
    const panel = Object.assign(document.createElement("div"), {
      id: "bg-mascot",
    });
    panel.dataset.smoothBackground = "600";
    panel.dataset.smoothEngine = "blend";
    document.body.prepend(panel);
  });
  const element = page.locator("#bg-mascot");
  await expect(element).toHaveCSS("background-image", /look-4/);
  await page.waitForTimeout(500);
  await element.evaluate((node) => node.classList.add("changed"));
  await expect(element).toHaveAttribute(
    "data-smoothframe-background-active",
    "",
  );
  await expect(element).toHaveCSS("background-image", "none");
  await expect(element).toHaveCSS("background-image", /happy/);
  await expect(element).not.toHaveAttribute(
    "data-smoothframe-background-active",
  );
});

test("revalidates cached image content and keeps the original on failed reads", async ({
  page,
}) => {
  await page.goto("./");
  await page.addScriptTag({ url: "./smoothframe/smoothframe.auto.js" });
  const primary = "apps/playground/public/assets/look-0.png";
  const updated = "apps/playground/public/assets/look-8.png";
  let file = primary;
  await page.route("**/variable.png", (route) =>
    route.fulfill({ path: file, contentType: "image/png" }),
  );
  const prepare = () =>
    page.evaluate(async () => {
      const sf = (
        window as unknown as { SmoothFrame: typeof Library.SmoothFrame }
      ).SmoothFrame;
      const transition = await sf.prepareTransition({
        from: "./variable.png",
        to: "./assets/look-4.png",
        engine: "motion",
        cache: "persistent",
      });
      const hit = transition.cacheHit;
      transition.dispose();
      return hit;
    });
  expect(await prepare()).toBe(false);
  expect(await prepare()).toBe(true);
  file = updated;
  expect(await prepare()).toBe(false);
  await page.route("**/restricted.png", (route) =>
    route.request().resourceType() === "image"
      ? route.fulfill({ path: updated, contentType: "image/png" })
      : route.abort(),
  );
  await page.evaluate(() => {
    const sf = (
      window as unknown as { SmoothFrame: typeof Library.SmoothFrame }
    ).SmoothFrame;
    const image = Object.assign(new Image(100, 100), {
      id: "restricted-img",
      src: "./assets/look-4.png",
    });
    image.dataset.smooth = "";
    document.body.prepend(image);
    sf.events.addEventListener("fallback", (event) => {
      const detail = (event as CustomEvent).detail;
      if (detail.to === "original") image.dataset.fallback = "true";
    });
  });
  const image = page.locator("#restricted-img");
  await page.waitForTimeout(500);
  await image.evaluate((img: HTMLImageElement) => {
    img.src = "./restricted.png";
  });
  await expect(image).toHaveAttribute("data-fallback", "true");
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(256);
  await expect(image).toHaveCSS("opacity", "1");
});
