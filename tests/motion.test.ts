import { describe, expect, it } from "vitest";
import {
  compose,
  estimateFlow,
  hasAmbiguousInteriorMotion,
  interpolate,
  readVector,
  sequenceHoldReason,
} from "../packages/smoothframe/src/motion";
import { wasmMatcher, wasmSupported } from "../packages/smoothframe/src/wasm";
import { fixture, gearFixture, premultipliedError } from "./fixture";
import type { Field, Raster } from "../packages/smoothframe/src/types";

describe("raster interpolation", () => {
  it("finds forward and backward displacement and improves a known midpoint", () => {
    const size = 128,
      from = fixture(size),
      to = fixture(size, "translation", 1),
      expected = fixture(size, "translation", 0.5);
    const flow = estimateFlow(from, to, 8);
    const v = readVector(flow.forward, 60, 55),
      w = readVector(flow.backward, 75, 55);
    expect(v[0]).toBeCloseTo(15, 0);
    expect(w[0]).toBeCloseTo(-15, 0);
    expect(v[2]).toBeGreaterThan(0.7);
    expect(
      premultipliedError(interpolate(from, to, 0.5, flow), expected),
    ).toBeLessThan(
      premultipliedError(interpolate(from, to, 0.5), expected) * 0.65,
    );
  });
  it("returns exact endpoints and supports temporal reversal", () => {
    const a = fixture(64),
      b = fixture(64, "translation", 1),
      flow = estimateFlow(a, b);
    expect(interpolate(a, b, 0, flow)).toBe(a);
    expect(interpolate(a, b, 1, flow)).toBe(b);
    const reverse = { forward: flow.backward, backward: flow.forward };
    expect(interpolate(a, b, 0.25, flow).data).toEqual(
      interpolate(b, a, 0.75, reverse).data,
    );
  });
  it("clarifies a still midpoint at its warped position", () => {
    const dot = (x: number): Raster => {
      const data = new Uint8ClampedArray(8 * 4);
      data.set([75, 120, 35, 255], x * 4);
      return { width: 8, height: 1, data };
    };
    const field = (x: number): Field => ({
      columns: 1,
      rows: 1,
      step: 8,
      vectors: Float32Array.of(x, 0, 1),
    });
    const from = dot(1),
      to = dot(5);
    const flow = { forward: field(2), backward: field(-2) };
    const moving = interpolate(from, to, 0.5, flow);
    const still = interpolate(from, to, 0.5, flow, 1);
    expect(moving.data[4 * 4 + 3]).toBe(128);
    expect(still.data).toEqual(dot(2).data);
  });
  it("limits warping of unchanged pixels around repeating gear teeth", () => {
    const from = gearFixture(0),
      to = gearFixture(1);
    const midpoint = interpolate(from, to, 0.5, estimateFlow(from, to, 9));
    const expected: number[] = [],
      actual: number[] = [];
    for (let i = 0; i < from.data.length; i += 4) {
      const pixel = from.data.subarray(i, i + 4);
      if (
        pixel[3] !== 255 ||
        pixel.some((value, c) => value !== to.data[i + c])
      )
        continue;
      expected.push(...pixel);
      actual.push(...midpoint.data.subarray(i, i + 4));
    }
    const stablePixels = (data: number[]): Raster => ({
      width: data.length / 4,
      height: 1,
      data: new Uint8ClampedArray(data),
    });
    expect(
      premultipliedError(stablePixels(actual), stablePixels(expected)),
    ).toBeLessThan(0.35);
  });
  it("detects ambiguous gear teeth without rejecting a coherent translation", () => {
    const gearStart = gearFixture(0),
      gearEnd = gearFixture(1);
    const shifted = fixture(128, "translation", 1),
      still = fixture(128);
    expect(
      hasAmbiguousInteriorMotion(
        gearStart,
        gearEnd,
        estimateFlow(gearStart, gearEnd, 9),
      ),
    ).toBe(true);
    expect(
      hasAmbiguousInteriorMotion(
        still,
        shifted,
        estimateFlow(still, shifted, 9),
      ),
    ).toBe(false);
  });
  it("blends alpha without leaking the hidden color of a transparent pixel", () => {
    const a: Raster = {
      width: 1,
      height: 1,
      data: Uint8ClampedArray.of(255, 0, 0, 255),
    };
    const b: Raster = {
      width: 1,
      height: 1,
      data: Uint8ClampedArray.of(0, 255, 255, 0),
    };
    expect(Array.from(interpolate(a, b, 0.5).data)).toEqual([255, 0, 0, 128]);
    expect(
      Array.from(
        compose([
          { image: a, weight: 0.25, warps: [] },
          { image: b, weight: 0.75, warps: [] },
        ]).data,
      ),
    ).toEqual([255, 0, 0, 64]);
  });
  it("holds a GIF transition when a modest opacity loss softens the silhouette", () => {
    const silhouette = (offset: number): Raster => {
      const data = new Uint8ClampedArray(14 * 6 * 4);
      for (let y = 1; y < 5; y++)
        for (let x = offset; x < offset + 10; x++)
          data.set([90, 140, 180, 255], (y * 14 + x) * 4);
      return { width: 14, height: 6, data };
    };
    const from = silhouette(1);
    expect(sequenceHoldReason(from, silhouette(3))).toBe("opacity-loss");
    expect(sequenceHoldReason(from, silhouette(2))).toBeUndefined();
  });
  it("matches the JavaScript field with the bundled WebAssembly patch matcher", () => {
    expect(wasmSupported()).toBe(true);
    const from = fixture(64),
      to = fixture(64, "translation", 1);
    expect(estimateFlow(from, to, 8, wasmMatcher)).toEqual(
      estimateFlow(from, to, 8),
    );
  });
});

it("keeps the original geometry during a one-sided alpha reveal", () => {
  const from = fixture(64, "occlusion", 0);
  const to = fixture(64, "occlusion", 1);
  const flow = estimateFlow(from, to);
  const expected = fixture(64, "occlusion", 0.5);
  expect(
    premultipliedError(interpolate(from, to, 0.5, flow), expected),
  ).toBeLessThan(0.2);
});
