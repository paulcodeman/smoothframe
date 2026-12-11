# Contributing

Use Node.js 24 and pnpm 11.25.0. Install with `pnpm install --frozen-lockfile`. Use `pnpm dev` for the demo and `pnpm format` to apply the shared formatter.

Run lint, typecheck, unit tests and the production build before proposing changes. For renderer, cache or DOM changes, run the browser tests and check the demo with reduced motion enabled. Include the browser/backend and source raster dimensions when reporting a visual or performance issue. Regenerate the original fixtures with `python scripts/generate_assets.py` and Pillow.
