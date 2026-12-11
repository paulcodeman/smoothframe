# SmoothFrame.js

**CSS transitions for raster content.** SmoothFrame estimates pixel motion between key images, prepares transitions in the browser, and reuses motion fields for later playback.

[Live demo](https://paulcodeman.github.io/smoothframe/) · [Documentation](docs/API.md) · [MIT license](LICENSE) · [Implementation report](docs/REPORT.md)

[![Deploy playground](https://github.com/paulcodeman/smoothframe/actions/workflows/deploy.yml/badge.svg)](https://github.com/paulcodeman/smoothframe/actions/workflows/deploy.yml)

![Original and SmoothFrame at a point between key poses](docs/comparison.png)

| Original                          | SmoothFrame                                                    |
| --------------------------------- | -------------------------------------------------------------- |
| Selects one of nine key poses     | Warps and blends neighboring key images across a 2D state grid |
| Animations hold each source frame | Samples between source frames at the target playback rate      |

## Quick start

With Node.js 24 and pnpm 11.25.0 installed:

```sh
pnpm install
pnpm dev
```

Open the Local URL printed by Vite. Move the pointer across the two mascots or drag on a touchscreen. Arrow keys work when the comparison is focused.

### HTML and classic script

Run `pnpm build` and serve the files from `apps/playground/dist/smoothframe/` on your origin or static CDN. Keep the script and worker together. A classic script loaded from a different origin may use the deferred CPU fallback when the browser blocks its worker.

```html
<script src="./smoothframe/smoothframe.auto.js" defer></script>
<img src="./neutral.png" data-smooth alt="Mascot" />
```

Change `img.src` as usual. Add `data-smooth-duration="220"`, `data-smooth-engine="motion"`, or `data-smooth-cache="true"` to tune it.

### Install the local npm package

```sh
pnpm build
pnpm --filter smoothframe pack
# In your application, use the actual path printed by pack:
pnpm add /path/to/smoothframe-0.1.0.tgz
```

```ts
import { SmoothFrame } from "smoothframe";
const controller = SmoothFrame.init({
  selector: ".mascot",
  engine: "auto",
  duration: 180,
  cache: "memory",
});
// Later, on route teardown:
controller.destroy();
```

### Mascot, GIF and sprite sheet

In the playground, use **GIF → Your animated GIF** to compare your file's original timing with interpolated playback. The file stays in the browser.

```ts
const mascot = await SmoothFrame.createStateMap({
  element: document.querySelector<HTMLCanvasElement>("#mascot")!,
  states: [0, 1, 2].map((y) =>
    [0, 1, 2].map((x) => `./assets/look-${3 * y + x}.png`),
  ),
  cache: "persistent",
});
mascot.bindPointer({ smoothing: 0.15 });
await mascot.ready;

const gif = await SmoothFrame.createAnimation({
  src: "./assets/mascot.gif",
  targetFPS: 60,
});
document.body.append(gif.canvas);
gif.play();

const sprite = await SmoothFrame.createSprite({
  src: "./assets/mascot-sheet.png",
  columns: 8,
  rows: 1,
  frames: 8,
  sourceFPS: 8,
  targetFPS: 60,
});
document.body.append(sprite.canvas);
sprite.play();
```

```html
<img src="./assets/mascot.gif" data-smooth-fps="60" alt="Animated mascot" />
<div data-smooth-background="200"></div>
```

See the [API reference](docs/API.md) for single-pair rendering, engine registration, playback controls and lifecycle methods. The [example directory](examples/README.md) maps each demo to runnable code.

## Engine compatibility

| Engine   | Implementation                                                                         | Availability                                                 |
| -------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `auto`   | Bidirectional motion; WebGPU rendering for eligible pairs, then CPU motion, then blend | Modern Canvas 2D browsers                                    |
| `motion` | Pyramidal block matching, inverse warping and confidence-weighted blend                | Worker when available, CPU task fallback                     |
| `webgpu` | WGSL warp and compositing with cached fields and resident textures                     | Secure context with a supported adapter, CPU motion fallback |
| `wasm`   | Pyramidal block matching with a WebAssembly patch-cost kernel                          | WebAssembly when allowed, JavaScript matcher otherwise       |
| `blend`  | Premultiplied-alpha crossfade                                                          | Canvas 2D                                                    |

GIF, PNG, JPEG, static WebP, raster sequences and PNG sprite sheets use Canvas and a bundled GIF decoder. Animated WebP and APNG depend on the browser exposing a usable `ImageDecoder` track. When declarative enhancement fails, the browser keeps showing its original image. See [limitations](docs/LIMITATIONS.md).

## Cache and privacy

Library defaults keep reusable motion fields in memory. Use `cache: "persistent"` or `data-smooth-cache="true"` for opt-in IndexedDB storage, and `cache: false` for private images. The playground uses persistent caching for its samples and disables caching for uploads. Keys hash decoded working pixels, dimensions, field settings and the algorithm version. Source URL requests use ordinary CORS and revalidation; neither pixels nor motion fields are uploaded. Self-hosted resources are the sample images, JavaScript and one module worker. The WebAssembly patch-cost kernel is bundled as bytes. The npm ESM worker uses a Blob URL so it survives dependency bundling. A CSP that blocks Blob workers uses the deferred CPU path. The auto engine uses the bundled WASM matcher for working rasters of at least 16,384 pixels when WASM is available, and uses the JS matcher for smaller rasters.

For long animations, the player prepares adjacent pairs and retains up to 12 transition handles. It samples along the source timeline and skips presentation ticks if the browser cannot keep up. Smaller working resolutions lower preparation and rendering costs. State maps share edge fields across triangles. See [architecture](ARCHITECTURE.md).

## Development

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install
pnpm test:e2e
pnpm benchmark
pnpm preview
```

See [benchmark methodology](benchmarks/README.md), [contributing](CONTRIBUTING.md) and the [roadmap](ROADMAP.md).

## GitHub Pages

1. Load your copy into a GitHub repository with a `main` branch.
2. Open **Settings → Pages → Build and deployment** and choose **GitHub Actions**.
3. Run **Deploy playground** from Actions or push to `main`.
4. Open the URL shown in the deployment step. Standard project sites use the repository name as a path segment.

The checked-in [workflow](.github/workflows/deploy.yml) validates and builds the library and static demo before creating a Pages deployment. Vite uses relative paths for project sites, user sites and custom domains. The production smoke tests serve the same output under `/smoothframe-demo/`. See the [official GitHub Pages setup guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

SmoothFrame source and original mascot art are distributed under MIT. The GIF decoder, [gifuct-js](https://github.com/matt-way/gifuct-js), and its parser dependency are distributed under MIT. Distributable bundles include their license notices.
