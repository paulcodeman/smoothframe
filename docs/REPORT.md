# Implementation report

## Delivered

- **Raster motion:** global registration, bidirectional multiscale block matching, confidence estimation, inverse warping and premultiplied composition. Canvas blending is available as a fallback. The WebAssembly kernel accelerates patch matching when selected. The WebGPU backend renders prepared pairs with WGSL and supports a borrowed GPU-backed surface.
- **Integrations:** typed pair and state-map APIs, automatic image source observation, interruption and latest-target handling, a single-image background adapter, GIF decoding, sprite sheets and timed raster sequences.
- **Playground:** synchronized nine-pose mascot comparison, GIF and sprite controls, dynamic image sources, local image uploads, a motion-field debugger, measured benchmarks and cache inspection. The demo supports pointer, keyboard, touch and reduced-motion preferences.
- **Distribution:** ESM and classic auto-init bundles, TypeScript declarations, original PNG/GIF assets, downloadable local package, static Vite build and a GitHub Pages workflow. The ESM bundle embeds its module-worker source so bundlers can pre-optimize it without moving a relative worker path. The classic script and Pages app use same-origin relative workers.

## Local verification

- Frozen install, lint, typecheck, unit tests and library/playground build passed.
- 21 production tests passed across Chromium, Firefox and WebKit. They ran from `/smoothframe-demo/` and covered cached reload, changed pixels at a stable URL, fallback after failed reads, dynamic DOM attachment, rapid interruption, animated playback, local upload, the debugger and narrow viewports.
- Chromium with SwiftShader rendered via the WebGPU backend and returned a GPU surface. Destroying the test GPU device switched the same transition to CPU motion and still drew the frame. The Firefox and WebKit run also exercised the CPU fallback. A touch drag on the narrow Chromium viewport updated the mascot.
- The package archive was unpacked into a separate Vite consumer. Its development server started the embedded worker and generated a motion field with zero failed requests.

## Recorded measurements

One local run on Node.js 24.13.0 x64, using the translation fixture and the JavaScript matcher. The error columns report mean absolute premultiplied channel error relative to a known midpoint. Smaller errors are better.

| Fixture     | Prepare both fields | Mean CPU frame | Motion error | Blend error |
| ----------- | ------------------: | -------------: | -----------: | ----------: |
| 64 × 64     |            35.30 ms |       11.06 ms |         0.36 |       10.30 |
| 128 × 128   |            33.11 ms |        5.70 ms |         0.68 |       10.06 |
| 256 × 256   |           132.26 ms |       31.25 ms |         0.20 |       10.04 |
| 512 × 512   |           414.50 ms |       81.79 ms |         0.31 |       10.01 |
| 1024 × 1024 |          1765.55 ms |      313.70 ms |         0.05 |       10.04 |

The 224 × 224 playground pair measured 199.5 ms uncached and 10.3 ms on a repeat cache hit in Chromium with WebGPU enabled. Both values include decoding. The 64-pixel CPU case ran first and includes warm-up effects. Run `pnpm benchmark` for the other fixtures and compare with your local readings.

## Scope of verification

The Pages workflow publishes the static build to the [public demo](https://paulcodeman.github.io/smoothframe/). Animated WebP and APNG depend on browser codec support and were outside the animated format smoke tests. The state map uses CPU warping. See [limitations](LIMITATIONS.md) and [roadmap](../ROADMAP.md).
