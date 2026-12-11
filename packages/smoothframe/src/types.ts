export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}
export interface Field {
  columns: number;
  rows: number;
  step: number;
  vectors: Float32Array;
}
export interface Flow {
  forward: Field;
  backward: Field;
  regional?: {
    outer: { x: number; y: number };
    inner: { x: number; y: number };
    stationarySoftAlpha?: boolean;
  };
}
export type Quality = "low" | "medium" | "high" | "auto";
export type CacheStrategy =
  "none" | "memory" | "persistent" | "frames" | "motion-fields" | "auto";
export type ImageSource =
  | string
  | Blob
  | ImageBitmap
  | ImageData
  | HTMLImageElement
  | HTMLCanvasElement;
export interface Options {
  engine?: string;
  quality?: Quality;
  cache?: CacheStrategy | boolean;
  duration?: number;
  fps?: number;
  resolutionScale?: number;
  fit?: "stretch" | "contain";
  signal?: AbortSignal;
}
export interface DrawTarget {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}
export interface PreparedTransition {
  readonly backend: string;
  readonly cacheHit: boolean;
  readonly cacheSource?: "memory" | "indexeddb";
  readonly width: number;
  readonly height: number;
  readonly motion?: Flow;
  readonly matcher?: "wasm" | "motion";
  readonly renderer?: "canvas2d" | "webgpu";
  gpuCompleted?(): Promise<void> | undefined;
  renderGPU?(
    progress: number,
    detail?: number,
  ): HTMLCanvasElement | OffscreenCanvas | undefined;
  getFrame(progress: number, detail?: number): Promise<ImageData>;
  draw(target: DrawTarget, progress: number, detail?: number): Promise<void>;
  dispose(): void;
}
export interface InterpolationEngine {
  readonly name: string;
  isSupported(): Promise<boolean>;
  initialize(): Promise<void>;
  prepare(
    from: ImageBitmap,
    to: ImageBitmap,
    options?: Options,
  ): Promise<PreparedTransition>;
  interpolate(
    transition: PreparedTransition,
    progress: number,
  ): Promise<ImageData>;
  dispose(): void;
}
export const clamp = (n: number, min = 0, max = 1) =>
  Math.min(max, Math.max(min, n));
export function progressValue(value: number) {
  if (!Number.isFinite(value)) throw new TypeError("Progress must be finite");
  return clamp(value);
}
