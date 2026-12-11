import {
  estimateFlow,
  interpolate,
  isStationary,
} from "../packages/smoothframe/src/motion";
import { fixture, premultipliedError } from "../tests/fixture";
const sizes = [64, 128, 256, 512, 1024];
const scenarios = [
  "translation",
  "rotation",
  "scale",
  "deformation",
  "expression",
  "large",
  "occlusion",
  "rapid",
];
for (const size of sizes) {
  const records = [];
  for (const name of scenarios) {
    const a = fixture(size, name, 0),
      b = fixture(size, name, 1),
      midpoint = fixture(size, name, 0.5);
    const begin = performance.now();
    const flow = estimateFlow(a, b, 10);
    const prepared = performance.now();
    const activeFlow = isStationary(flow) ? undefined : flow;
    const output = new Uint8ClampedArray(a.data.length);
    const samples = name === "rapid" ? 12 : 3;
    const times = [];
    let frame = midpoint;
    for (let i = 0; i < samples; i++) {
      const start = performance.now();
      frame = interpolate(
        a,
        b,
        name === "rapid" ? 0.5 + Math.sin(i) * 0.45 : 0.5,
        activeFlow,
        0,
        output,
      );
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    if (name === "rapid") frame = interpolate(a, b, 0.5, activeFlow);
    records.push({
      input: name,
      preparationMs: +(prepared - begin).toFixed(2),
      meanCpuFrameMs: +(
        times.reduce((sum, time) => sum + time, 0) / samples
      ).toFixed(2),
      p95CpuFrameMs: +times[Math.ceil(samples * 0.95) - 1].toFixed(2),
      motionPixelError: +premultipliedError(frame, midpoint).toFixed(2),
      blendPixelError: +premultipliedError(
        interpolate(a, b, 0.5),
        midpoint,
      ).toFixed(2),
      fieldKiB: +(
        (flow.forward.vectors.byteLength + flow.backward.vectors.byteLength) /
        1024
      ).toFixed(1),
    });
  }
  console.log(
    `\n${size} × ${size} · Node ${process.version} · ${process.arch}`,
  );
  console.table(records);
}
