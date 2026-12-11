import { estimateFlow } from "./motion";
import type { Job } from "./jobs";
import { wasmMatcher, wasmSupported } from "./wasm";
globalThis.onmessage = ({ data }: MessageEvent<Job>) => {
  try {
    const flow = estimateFlow(
      data.from,
      data.to,
      data.step,
      data.wasm && wasmSupported() ? wasmMatcher : undefined,
    );
    (
      postMessage as unknown as (
        message: object,
        transfer: Transferable[],
      ) => void
    )({ flow }, [
      flow.forward.vectors.buffer as ArrayBuffer,
      flow.backward.vectors.buffer as ArrayBuffer,
    ]);
  } catch (error) {
    postMessage({ error: String(error) });
  }
};
