import { context, drawPixels, surface } from "./raster";
import { mixTuning, softAlpha } from "./motion";
import type { DrawTarget, Flow, Raster } from "./types";

const shader = /* wgsl */ `
struct Params {
  width:u32, height:u32, cols:u32, rows:u32, step:f32, progress:f32,
  detail:f32, regional:f32, outer:vec2f, inner:vec2f
}
@group(0) @binding(0) var a: texture_2d<f32>;
@group(0) @binding(1) var b: texture_2d<f32>;
@group(0) @binding(2) var samplerLinear: sampler;
@group(0) @binding(3) var<storage, read> forward: array<vec4f>;
@group(0) @binding(4) var<storage, read> backward: array<vec4f>;
@group(0) @binding(5) var<uniform> p: Params;

@vertex fn vertex(@builtin(vertex_index) n: u32) -> @builtin(position) vec4f {
  let xy = array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
  return vec4f(xy[n],0,1);
}
fn readAt(i:vec2u, reverse:bool) -> vec3f {
  let index = i.y * p.cols + i.x;
  return select(forward[index].xyz, backward[index].xyz, reverse);
}
fn vectorAt(pos:vec2f, reverse:bool) -> vec3f {
  let edge = vec2u(p.cols-1,p.rows-1);
  let g = clamp(pos / p.step, vec2f(0), vec2f(edge));
  let lo = vec2u(g);
  let hi = min(lo + vec2u(1),edge);
  let f = fract(g);
  return mix(mix(readAt(lo,reverse),readAt(vec2u(hi.x,lo.y),reverse),f.x),
             mix(readAt(vec2u(lo.x,hi.y),reverse),readAt(hi,reverse),f.x),f.y);
}
fn sampleAt(t:texture_2d<f32>, pos:vec2f) -> vec4f {
  let size = vec2f(f32(p.width),f32(p.height));
  let fade = clamp(min(pos+vec2f(1),size-pos),vec2f(0),vec2f(1));
  return textureSampleLevel(t,samplerLinear,(pos+vec2f(0.5))/size,0) * fade.x * fade.y;
}
fn sampleEnergy(pixel:vec4f) -> f32 {
  return dot(pixel.rgb,pixel.rgb)/3 + pixel.a*pixel.a;
}
fn sampleDistance(left:vec4f, right:vec4f) -> f32 {
  return dot(abs(left-right),vec4f(0.25));
}
fn regionalCost(xy:vec2f, shift:vec2f, centerA:vec4f, centerB:vec4f) -> f32 {
  let left = sampleAt(a,xy-shift*p.progress);
  let right = sampleAt(b,xy+shift*(1-p.progress));
  let deltaA = centerA.rgb-left.rgb;
  let deltaB = centerB.rgb-right.rgb;
  let contrast = select(vec3f(0),min(abs(deltaA),abs(deltaB)),deltaA*deltaB>vec3f(0));
  return sampleDistance(left,right)-dot(contrast,vec3f(0.25/3));
}
fn regionalMix(left:vec4f, right:vec4f) -> vec4f {
  let endpoint = select(1.0,0.0,p.progress<=0.5);
  let phase = mix(p.progress,endpoint,p.detail*0.3*clamp((sampleDistance(left,right)-0.04)/0.12,0,1));
  return mix(left,right,phase);
}
fn softWeight(alpha:f32) -> f32 {
  return clamp((${softAlpha.ceiling}-alpha)/${softAlpha.range},0,1);
}
fn stationarySoft(xy:vec2f, outerA:vec4f, outerB:vec4f, warped:vec4f) -> vec4f {
  let openness = softWeight(max(outerA.a,outerB.a));
  if (openness <= 0) { return warped; }
  let left = sampleAt(a,xy);
  let right = sampleAt(b,xy);
  let visibleA = softWeight(left.a);
  let visibleB = softWeight(right.a);
  let weightA = visibleA*(1-p.progress);
  let weightB = visibleB*p.progress;
  let total = weightA+weightB;
  if (total <= 0) { return warped; }
  let error = (4*sampleDistance(left,right)+2*abs(left.a-right.a))/3;
  let uncertainty = clamp((error-${softAlpha.errorFloor})/${softAlpha.errorRange},0,1);
  let support = clamp(max(left.a*visibleA,right.a*visibleB)/${softAlpha.support},0,1);
  let fixedWeight = openness*max(visibleA,visibleB)*support*(1-uncertainty*min(visibleA,visibleB));
  return mix(warped,(left*weightA+right*weightB)/total,fixedWeight);
}
fn regionalFrame(xy:vec2f) -> vec4f {
  let outerA = sampleAt(a,xy-p.outer*p.progress);
  let outerB = sampleAt(b,xy+p.outer*(1-p.progress));
  let outer = regionalMix(outerA,outerB);
  if (min(outerA.a,outerB.a) <= 0.8) {
    if (p.regional == 2) { return stationarySoft(xy,outerA,outerB,outer); }
    return outer;
  }
  let innerA = sampleAt(a,xy-p.inner*p.progress);
  let innerB = sampleAt(b,xy+p.inner*(1-p.progress));
  let opacity = min(min(outerA.a,outerB.a),min(innerA.a,innerB.a));
  if (opacity <= 0.8 || sampleDistance(outerA,innerA)+sampleDistance(outerB,innerB) <= 0.008) { return outer; }
  var advantage = sampleDistance(outerA,outerB)-sampleDistance(innerA,innerB);
  let offsets = array<vec2f,4>(vec2f(-3,0),vec2f(3,0),vec2f(0,-3),vec2f(0,3));
  for (var i = 0u; i < 4u; i++) {
    let at = xy + offsets[i];
    advantage += regionalCost(at,p.outer,outerA,outerB) - regionalCost(at,p.inner,innerA,innerB);
  }
  let w = clamp(advantage/0.175,0,1)*clamp((opacity-0.8)/0.17,0,1);
  return mix(outer,regionalMix(innerA,innerB),w);
}
@fragment fn fragment(@builtin(position) position:vec4f) -> @location(0) vec4f {
  let xy = position.xy - vec2f(0.5);
  if (p.regional != 0) { return regionalFrame(xy); }
  var v = vectorAt(xy,false);
  var w = vectorAt(xy,true);
  v = vectorAt(xy - v.xy*p.progress,false);
  w = vectorAt(xy - w.xy*(1-p.progress),true);
  let u = (1-p.progress) * (0.25+0.75*v.z);
  let z = p.progress * (0.25+0.75*w.z);
  let left = sampleAt(a,xy-v.xy*p.progress*clamp((v.z-0.08)/0.62,0,1));
  let right = sampleAt(b,xy-w.xy*(1-p.progress)*clamp((w.z-0.08)/0.62,0,1));
  let total = u+z;
  let linear = (left*u+right*z)/total;
  let variance = (sampleEnergy(left)*u+sampleEnergy(right)*z)/total - sampleEnergy(linear);
  let confidence = (v.z*u+w.z*z)/total;
  let strength = clamp((variance-${mixTuning.varianceFloor})/${mixTuning.varianceRange},0,1)*clamp((${mixTuning.confidenceCeiling}-confidence)/${mixTuning.confidenceRange},0,1);
  let uc = u*u*u;
  let zc = z*z*z;
  let mixed = mix(linear,(left*uc+right*zc)/(uc+zc),strength);
  let reference = select(right,left,p.progress<=0.5);
  return mix(mixed,reference,p.detail*clamp((variance-${mixTuning.detailFloor})/${mixTuning.detailRange},0,1));
}`;
let devicePromise: Promise<GPUDevice | undefined> | undefined;
let active = 0;
const lost = new WeakSet<GPUDevice>();
const pipelines = new WeakMap<GPUDevice, Promise<GPURenderPipeline>>();
const textures = new WeakMap<
  GPUDevice,
  WeakMap<Raster, { texture: GPUTexture; refs: number }>
>();

function acquireTexture(device: GPUDevice, image: Raster) {
  let pool = textures.get(device);
  if (!pool) textures.set(device, (pool = new WeakMap()));
  const { width, height } = image;
  let entry = pool.get(image);
  if (!entry) {
    const source = surface(width, height);
    context(source, false).putImageData(drawPixels(image), 0, 0);
    const texture = device.createTexture({
      size: [width, height],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    try {
      device.queue.copyExternalImageToTexture(
        { source },
        { texture, premultipliedAlpha: true },
        [width, height],
      );
    } catch (error) {
      texture.destroy();
      throw error;
    }
    entry = { texture, refs: 0 };
    pool.set(image, entry);
  }
  const view = entry.texture.createView();
  entry.refs++;
  return {
    view,
    release() {
      if (--entry.refs) return;
      entry.texture.destroy();
      pool.delete(image);
    },
  };
}
export function gpuDevice() {
  return (devicePromise ??= (async () => {
    try {
      const adapter = await navigator.gpu?.requestAdapter();
      const device = await adapter?.requestDevice();
      if (device)
        void device.lost.then(() => {
          lost.add(device);
          devicePromise = undefined;
        });
      return device;
    } catch {
      return undefined;
    }
  })());
}
export async function gpuRenderer(from: Raster, to: Raster, flow: Flow) {
  const device = await gpuDevice();
  if (!device || active >= 8) return;
  const { width, height } = from;
  const canvas = surface(width, height);
  const gpu = canvas.getContext("webgpu") as GPUCanvasContext | null;
  if (!gpu) return;
  const format = navigator.gpu.getPreferredCanvasFormat();
  const resources: GPUBuffer[] = [];
  const releases: Array<() => void> = [];
  active++;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    active--;
    gpu.unconfigure();
    for (const resource of resources) resource.destroy();
    for (const release of releases) release();
  };
  try {
    const texture = (image: Raster) => {
      const { view, release } = acquireTexture(device, image);
      releases.push(release);
      return view;
    };
    const buffer = (size: number, usage: number) => {
      const result = device.createBuffer({
        size,
        usage: usage | GPUBufferUsage.COPY_DST,
      });
      resources.push(result);
      return result;
    };
    const fieldBuffer = (field: Float32Array) => {
      const aligned = new Float32Array((field.length / 3) * 4);
      for (let i = 0; i < field.length / 3; i++)
        aligned.set(field.subarray(i * 3, i * 3 + 3), i * 4);
      const result = buffer(aligned.byteLength, GPUBufferUsage.STORAGE);
      device.queue.writeBuffer(result, 0, aligned);
      return { buffer: result };
    };
    gpu.configure({ device, format, alphaMode: "premultiplied" });
    let pipeline = pipelines.get(device);
    if (!pipeline) {
      const module = device.createShaderModule({ code: shader });
      pipeline = device.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module, entryPoint: "vertex" },
        fragment: { module, entryPoint: "fragment", targets: [{ format }] },
      });
      pipelines.set(device, pipeline);
      void pipeline.catch(() => pipelines.delete(device));
    }
    const program = await pipeline;
    const params = buffer(48, GPUBufferUsage.UNIFORM);
    const bindGroup = device.createBindGroup({
      layout: program.getBindGroupLayout(0),
      entries: [
        texture(from),
        texture(to),
        device.createSampler({ minFilter: "linear", magFilter: "linear" }),
        fieldBuffer(flow.forward.vectors),
        fieldBuffer(flow.backward.vectors),
        { buffer: params },
      ].map((resource, binding) => ({ resource, binding })),
    });
    const data = new ArrayBuffer(48);
    new Uint32Array(data).set([
      width,
      height,
      flow.forward.columns,
      flow.forward.rows,
    ]);
    new Float32Array(data)[4] = flow.forward.step;
    if (flow.regional)
      new Float32Array(data).set(
        [
          flow.regional.stationarySoftAlpha ? 2 : 1,
          flow.regional.outer.x,
          flow.regional.outer.y,
          flow.regional.inner.x,
          flow.regional.inner.y,
        ],
        7,
      );
    const render = (progress: number, detail = 0) => {
      if (disposed || lost.has(device)) throw new Error("GPU device lost");
      new Float32Array(data)[5] = progress;
      new Float32Array(data)[6] = detail;
      device.queue.writeBuffer(params, 0, data);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: gpu.getCurrentTexture().createView(),
            loadOp: "clear",
            storeOp: "store",
            clearValue: [0, 0, 0, 0],
          },
        ],
      });
      pass.setPipeline(program);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
      return canvas;
    };
    return {
      dispose,
      render,
      completed: () => device.queue.onSubmittedWorkDone(),
      draw(target: DrawTarget, progress: number, detail = 0) {
        const source = render(progress, detail);
        const ctx = target.canvas.getContext("2d") as
          CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
        if (!ctx) throw new Error("Canvas 2D is unavailable");
        const {
          x = 0,
          y = 0,
          width: w = target.canvas.width,
          height: h = target.canvas.height,
        } = target;
        ctx.clearRect(x, y, w, h);
        ctx.drawImage(source, x, y, w, h);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
