import { estimateFlow } from "./motion";
import { wasmMatcher, wasmSupported } from "./wasm";
import type { Raster, Flow } from "./types";

export type Job = { from: Raster; to: Raster; step: number; wasm: boolean };
let worker: Worker | undefined;
type Pending = {
  job: Job;
  priority: number;
  signal?: AbortSignal;
  resolve: (flow: Flow) => void;
  reject: (error: unknown) => void;
  cleanup?: () => void;
};
const queue: Pending[] = [];
let running = false;
function run() {
  if (running) return;
  const task = queue.shift();
  if (!task) return;
  running = true;
  const { job, resolve, reject, signal } = task;
  const finish = () => {
    task.cleanup?.();
    running = false;
    run();
  };
  const fallback = () =>
    setTimeout(() => {
      try {
        signal?.throwIfAborted();
        resolve(
          estimateFlow(
            job.from,
            job.to,
            job.step,
            job.wasm && wasmSupported() ? wasmMatcher : undefined,
          ),
        );
      } catch (error) {
        reject(error);
      } finally {
        finish();
      }
    }, 0);
  try {
    worker ??= new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
      name: "SmoothFrame motion",
    });
    task.cleanup?.();
    const abort = () => {
      worker?.terminate();
      worker = undefined;
      reject(signal?.reason);
      finish();
    };
    signal?.addEventListener("abort", abort, { once: true });
    task.cleanup = () => signal?.removeEventListener("abort", abort);
    worker.onmessage = ({
      data,
    }: MessageEvent<{ flow?: Flow; error?: string }>) => {
      if (data.flow) resolve(data.flow);
      else reject(new Error(data.error));
      finish();
    };
    worker.onerror = () => {
      worker?.terminate();
      worker = undefined;
      task.cleanup?.();
      fallback();
    };
    worker.postMessage(job);
  } catch {
    worker?.terminate();
    worker = undefined;
    task.cleanup?.();
    fallback();
  }
}
export function compute(
  job: Job,
  signal?: AbortSignal,
  priority = 0,
): Promise<Flow> {
  signal?.throwIfAborted();
  if (queue.length >= 24)
    return Promise.reject(new Error("Motion queue is full"));
  return new Promise((resolve, reject) => {
    const task: Pending = { job, priority, signal, resolve, reject };
    const abort = () => {
      const index = queue.indexOf(task);
      if (index >= 0) queue.splice(index, 1);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    task.cleanup = () => signal?.removeEventListener("abort", abort);
    queue.push(task);
    queue.sort((a, b) => b.priority - a.priority);
    run();
  });
}
