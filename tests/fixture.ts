import type { Raster } from "../packages/smoothframe/src/types";

export function fixture(
  size: number,
  transform = "translation",
  progress = 0,
): Raster {
  const data = new Uint8ClampedArray(size * size * 4);
  const angle = transform === "rotation" ? progress * 0.6 : 0;
  const scale = transform === "scale" ? 1 + 0.35 * progress : 1;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let u = x / size - 0.5,
        v = y / size - 0.5;
      if (
        transform === "translation" ||
        transform === "large" ||
        transform === "rapid"
      )
        u -= (transform === "large" ? 0.24 : 0.12) * progress;
      if (transform === "deformation") u -= progress * Math.sin(v * 18) * 0.08;
      [u, v] = [
        (u * Math.cos(angle) + v * Math.sin(angle)) / scale,
        (-u * Math.sin(angle) + v * Math.cos(angle)) / scale,
      ];
      const edge = Math.max(Math.abs(u) / 0.26, Math.abs(v) / 0.25);
      if (edge > 1.015) continue;
      const i = (y * size + x) * 4;
      const stripe = Math.sin(u * 115) * Math.cos(v * 69);
      const eye =
        Math.abs(v + 0.08) < 0.035 && Math.abs(Math.abs(u) - 0.09) < 0.03;
      const mouth =
        Math.abs(
          v -
            0.09 -
            (transform === "expression" ? progress * (u * u * 5 - 0.03) : 0),
        ) < 0.015 && Math.abs(u) < 0.1;
      data[i] = eye || mouth ? 210 : 90 + stripe * 55;
      data[i + 1] = eye || mouth ? 240 : 155 + stripe * 60;
      data[i + 2] = eye || mouth ? 180 : 90 + stripe * 40;
      data[i + 3] =
        Math.min(255, (1.015 - edge) * 4000) *
        (transform === "occlusion" && u > 0 ? 1 - progress : 1);
    }
  return { width: size, height: size, data };
}
export function premultipliedError(a: Raster, b: Raster) {
  let total = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    total += Math.abs(a.data[i + 3] - b.data[i + 3]);
    for (let c = 0; c < 3; c++)
      total +=
        Math.abs(
          a.data[i + c] * a.data[i + 3] - b.data[i + c] * b.data[i + 3],
        ) / 255;
  }
  return total / a.data.length;
}
