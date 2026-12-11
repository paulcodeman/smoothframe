import type { MatchFactory } from "./motion";
import { wasmBytes } from "./wasm-bytes";

let module: WebAssembly.Module | undefined;
export function wasmSupported() {
  try {
    module ??= new WebAssembly.Module(
      Uint8Array.from(atob(wasmBytes), (value) => value.charCodeAt(0)),
    );
    return true;
  } catch {
    return false;
  }
}

let instance:
  | { memory: WebAssembly.Memory; patchCost: (...args: number[]) => number }
  | undefined;
export const wasmMatcher: MatchFactory = (a, b) => {
  if (!wasmSupported())
    throw new Error("WebAssembly patch matcher unavailable");
  instance ??= new WebAssembly.Instance(module!)
    .exports as unknown as NonNullable<typeof instance>;
  const { memory, patchCost } = instance;
  const levels = [...a, ...b];
  const bytes = levels.reduce(
    (total, level) => total + level.pixels.byteLength,
    0,
  );
  const pages = Math.ceil((bytes - memory.buffer.byteLength) / 65536);
  if (pages > 0) memory.grow(pages);
  const offsets = new Map<(typeof levels)[number], number>();
  let offset = 0;
  for (const level of levels) {
    offsets.set(level, offset);
    new Float32Array(memory.buffer, offset, level.pixels.length).set(
      level.pixels,
    );
    offset += level.pixels.byteLength;
  }
  return (from, to, x, y, dx, dy, r) =>
    patchCost(
      offsets.get(from)!,
      offsets.get(to)!,
      from.width,
      from.height,
      x,
      y,
      dx,
      dy,
      r,
    );
};
