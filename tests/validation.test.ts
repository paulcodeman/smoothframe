import { expect, it } from "vitest";
import { progressValue } from "../packages/smoothframe/src/types";
import { timing, validateSize } from "../packages/smoothframe/src/raster";
it("validates raster sizes and timeline inputs", () => {
  expect(() => validateSize(8192, 8192)).toThrow(RangeError);
  expect(() => validateSize(0, 2)).toThrow(RangeError);
  expect(() => timing({ fps: NaN })).toThrow(RangeError);
  expect(() => progressValue(Infinity)).toThrow(TypeError);
  expect(progressValue(4)).toBe(1);
  expect(progressValue(-3)).toBe(0);
  expect(timing({ fps: 200 }).fps).toBe(120);
});

it("rejects oversized PNG dimensions before decoding a bitmap", async () => {
  const { checkImageHeader } =
    await import("../packages/smoothframe/src/raster");
  const buffer = new Uint8Array(24);
  buffer.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(buffer.buffer);
  view.setUint32(16, 8192);
  view.setUint32(20, 8192);
  await expect(checkImageHeader(new Blob([buffer]))).rejects.toThrow(
    RangeError,
  );
});
